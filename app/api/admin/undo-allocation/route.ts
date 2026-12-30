import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/timeout-client";

type UndoRequest = {
  batchId?: string;
  mode?: "preview" | "confirm";
};

type ItemRow = {
  contact_id: number;
  previous_assigned_to: string | null;
  previous_assigned_to_name: string | null;
  previous_assigned_at: string | null;
  new_assigned_to: string | null;
  new_assigned_to_name: string | null;
  new_assigned_at: string | null;
};

export async function POST(request: NextRequest) {
  try {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const authHeader = request.headers.get("authorization");
    if (!url || !anon || !service || !authHeader?.startsWith("Bearer ")) {
      return NextResponse.json({ success: false, message: "Unauthorized." }, { status: 401 });
    }
    const caller = createClient(url, anon, { global: { headers: { Authorization: authHeader } }, auth: { persistSession: false, autoRefreshToken: false } });
    const supabase = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } });
    const {
      data: { user },
      error: authError,
    } = await caller.auth.getUser();

    if (authError || !user) {
      return NextResponse.json({ success: false, message: "Unauthorized." }, { status: 401 });
    }

    const { data: callerProfile } = await supabase
      .from("profiles")
      .select("role, is_active, can_view_allocate_data")
      .eq("id", user.id)
      .single();

    if (
      !callerProfile ||
      callerProfile.is_active === false ||
      (callerProfile.role !== "superadmin" && callerProfile.can_view_allocate_data !== true)
    ) {
      return NextResponse.json(
        { success: false, message: "You do not have permission to undo allocations." },
        { status: 403 }
      );
    }

    const body = (await request.json()) as UndoRequest;
    const batchId = String(body.batchId || "").trim();
    const mode = body.mode === "confirm" ? "confirm" : "preview";

    if (!batchId) {
      return NextResponse.json({ success: false, message: "Allocation batch is required." }, { status: 400 });
    }

    const { data: batch, error: batchError } = await supabase
      .from("allocation_batches")
      .select("id, action, created_at, contact_count, status, undo_count")
      .eq("id", batchId)
      .single();

    if (batchError || !batch) {
      return NextResponse.json(
        { success: false, message: batchError?.message || "Allocation batch not found." },
        { status: 404 }
      );
    }

    if (!["allocate", "reallocate"].includes(batch.action)) {
      return NextResponse.json({ success: false, message: "This batch cannot be undone." }, { status: 409 });
    }

    if (batch.status === "failed" || batch.status === "processing") {
      return NextResponse.json(
        { success: false, message: `Batch status is ${batch.status}; safe undo is unavailable.` },
        { status: 409 }
      );
    }

    const { data: items, error: itemError } = await supabase
      .from("allocation_batch_items")
      .select("contact_id, previous_assigned_to, previous_assigned_to_name, previous_assigned_at, new_assigned_to, new_assigned_to_name, new_assigned_at")
      .eq("batch_id", batchId);

    if (itemError || !items || items.length === 0) {
      return NextResponse.json(
        { success: false, message: itemError?.message || "No allocation items found." },
        { status: 404 }
      );
    }

    const safeItems = items as ItemRow[];
    const contactIds = safeItems.map((item) => item.contact_id);

    const { data: currentContacts, error: currentError } = await supabase
      .from("contacts_master")
      .select("id, assigned_to")
      .in("id", contactIds);

    if (currentError) {
      return NextResponse.json({ success: false, message: currentError.message }, { status: 500 });
    }

    const currentOwner = new Map<number, string | null>();
    (currentContacts ?? []).forEach((row: any) => currentOwner.set(row.id, row.assigned_to ?? null));

    const { data: workedRows, error: workedError } = await supabase
      .from("contact_call_logs")
      .select("contact_id")
      .in("contact_id", contactIds)
      .gte("created_at", batch.created_at);

    if (workedError) {
      return NextResponse.json({ success: false, message: workedError.message }, { status: 500 });
    }

    const workedIds = new Set<number>((workedRows ?? []).map((row: any) => Number(row.contact_id)));
    const alreadyUndone = new Set<number>();

    const { data: undoBatches } = await supabase
      .from("allocation_batches")
      .select("id")
      .eq("action", "undo")
      .eq("source_batch_id", batchId)
      .eq("status", "completed");

    if ((undoBatches ?? []).length > 0) {
      const undoIds = (undoBatches ?? []).map((row: any) => row.id);
      const { data: priorUndoItems } = await supabase
        .from("allocation_batch_items")
        .select("contact_id")
        .in("batch_id", undoIds);
      (priorUndoItems ?? []).forEach((row: any) => alreadyUndone.add(Number(row.contact_id)));
    }

    const ownerChangedIds = new Set<number>();
    const eligible = safeItems.filter((item) => {
      if (alreadyUndone.has(item.contact_id)) return false;
      if (workedIds.has(item.contact_id)) return false;
      const current = currentOwner.get(item.contact_id) ?? null;
      const expected = item.new_assigned_to ?? null;
      if (current !== expected) {
        ownerChangedIds.add(item.contact_id);
        return false;
      }
      return true;
    });

    const summary = {
      total: safeItems.length,
      undoable: eligible.length,
      worked: safeItems.filter((item) => workedIds.has(item.contact_id)).length,
      ownerChanged: ownerChangedIds.size,
      alreadyUndone: alreadyUndone.size,
    };

    if (mode === "preview") {
      return NextResponse.json({
        success: true,
        batchId,
        summary,
        message:
          eligible.length > 0
            ? `${eligible.length} untouched contact(s) can be safely undone.`
            : "No untouched contacts are currently eligible for undo.",
      });
    }

    if (eligible.length === 0) {
      return NextResponse.json(
        { success: false, message: "No untouched contacts are eligible for undo.", summary },
        { status: 409 }
      );
    }

    const undoNow = new Date().toISOString();
    const undoBatchId = crypto.randomUUID();

    const { error: undoBatchError } = await supabase.from("allocation_batches").insert({
      id: undoBatchId,
      action: "undo",
      source_batch_id: batchId,
      created_by: user.id,
      contact_count: eligible.length,
      csr_count: 0,
      status: "processing",
      notes: `Safe undo of ${eligible.length} untouched contact(s) from allocation ${batchId}.`,
    });

    if (undoBatchError) {
      return NextResponse.json({ success: false, message: undoBatchError.message }, { status: 500 });
    }

    const undoItemRows = eligible.map((item) => ({
      batch_id: undoBatchId,
      contact_id: item.contact_id,
      previous_assigned_to: item.new_assigned_to,
      previous_assigned_to_name: item.new_assigned_to_name,
      previous_assigned_at: batch.created_at,
      new_assigned_to: item.previous_assigned_to,
      new_assigned_to_name: item.previous_assigned_to_name,
      new_assigned_at: item.previous_assigned_at,
    }));

    const { error: undoItemError } = await supabase
      .from("allocation_batch_items")
      .insert(undoItemRows);

    if (undoItemError) {
      await supabase.from("allocation_batches").update({ status: "failed", notes: undoItemError.message }).eq("id", undoBatchId);
      return NextResponse.json({ success: false, message: undoItemError.message }, { status: 500 });
    }

    const restoredItems: ItemRow[] = [];

    for (const item of eligible) {
      const { error: restoreError } = await supabase
        .from("contacts_master")
        .update({
          assigned_to: item.previous_assigned_to,
          assigned_to_name: item.previous_assigned_to_name,
          assigned_at: item.previous_assigned_at,
        })
        .eq("id", item.contact_id)
        .eq("assigned_to", item.new_assigned_to);

      if (restoreError) {
        // Best-effort rollback of contacts already restored in this undo attempt.
        for (const restored of restoredItems) {
          await supabase
            .from("contacts_master")
            .update({
              assigned_to: restored.new_assigned_to,
              assigned_to_name: restored.new_assigned_to_name,
              assigned_at: restored.new_assigned_at,
            })
            .eq("id", restored.contact_id);
        }

        await supabase
          .from("allocation_batches")
          .update({
            status: "failed",
            notes: `${restoreError.message}. Automatic undo rollback was attempted.`,
          })
          .eq("id", undoBatchId);
        return NextResponse.json(
          {
            success: false,
            message: `${restoreError.message}. Undo stopped and a rollback was attempted. Undo batch ${undoBatchId} is marked failed for review.`,
          },
          { status: 500 }
        );
      }

      restoredItems.push(item);
    }

    await supabase.from("allocation_batches").update({ status: "completed" }).eq("id", undoBatchId);

    const newUndoCount = Number(batch.undo_count || 0) + eligible.length;
    const fullyUndone = newUndoCount >= safeItems.length;

    await supabase
      .from("allocation_batches")
      .update({
        undo_count: newUndoCount,
        status: fullyUndone ? "undone" : "partially_undone",
        undone_at: fullyUndone ? undoNow : null,
        undone_by: fullyUndone ? user.id : null,
      })
      .eq("id", batchId);

    return NextResponse.json({
      success: true,
      batchId,
      undoBatchId,
      summary: { ...summary, undoneNow: eligible.length },
      message: `${eligible.length} untouched contact(s) were safely restored to their previous assignment state.`,
    });
  } catch (error) {
    console.error("undo-allocation API error:", error);
    return NextResponse.json(
      {
        success: false,
        message: error instanceof Error ? error.message : "Unable to process allocation undo.",
      },
      { status: 500 }
    );
  }
}
