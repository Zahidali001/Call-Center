import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/timeout-client";

const PAGE_SIZE = 1000;
const CONTACT_CHUNK_SIZE = 500;

function chunks<T>(items: T[], size: number) {
  const result: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    result.push(items.slice(index, index + size));
  }
  return result;
}

function snapshotDataDates(snapshot: unknown) {
  if (!snapshot || typeof snapshot !== "object") return [] as string[];
  const value = snapshot as Record<string, unknown>;
  const storedDates = Array.isArray(value.dataDates)
    ? value.dataDates
        .map((date) => String(date || "").slice(0, 10))
        .filter((date) => /^\d{4}-\d{2}-\d{2}$/.test(date))
    : [];
  if (storedDates.length > 0) return Array.from(new Set(storedDates)).sort();

  const filteredDate = String(value.date || "").slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(filteredDate) ? [filteredDate] : [];
}

export async function GET(request: NextRequest) {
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
        { success: false, message: "You do not have permission to view allocation history." },
        { status: 403 }
      );
    }

    const { data: batches, error: batchError } = await supabase
      .from("allocation_batches")
      .select("id, action, source_batch_id, created_by, created_at, contact_count, csr_count, status, distribution, undo_count, undone_at, undone_by, notes, filter_snapshot")
      .in("action", ["allocate", "reallocate"])
      .order("created_at", { ascending: false })
      .limit(20);

    if (batchError) {
      return NextResponse.json(
        {
          success: false,
          message:
            batchError.message ||
            "Allocation history is unavailable. Run the allocation history migration first.",
        },
        { status: 500 }
      );
    }

    const dataDatesByBatch = new Map<string, Set<string>>();
    const unresolvedBatchIds: string[] = [];
    for (const batch of batches ?? []) {
      const storedDates = snapshotDataDates((batch as any).filter_snapshot);
      if (storedDates.length > 0) {
        dataDatesByBatch.set(batch.id, new Set(storedDates));
      } else {
        unresolvedBatchIds.push(batch.id);
        dataDatesByBatch.set(batch.id, new Set());
      }
    }

    // Older allocation batches did not save their data dates. Resolve those
    // from the exact contacts recorded in allocation_batch_items so historical
    // rows are also correct without requiring a database migration.
    if (unresolvedBatchIds.length > 0) {
      const itemRows: Array<{ batch_id: string; contact_id: number }> = [];
      for (let from = 0; ; from += PAGE_SIZE) {
        const { data, error } = await supabase
          .from("allocation_batch_items")
          .select("batch_id, contact_id")
          .in("batch_id", unresolvedBatchIds)
          .order("batch_id", { ascending: true })
          .order("contact_id", { ascending: true })
          .range(from, from + PAGE_SIZE - 1);
        if (error) throw error;
        const rows = (data ?? []) as Array<{ batch_id: string; contact_id: number }>;
        itemRows.push(...rows);
        if (rows.length < PAGE_SIZE) break;
      }

      const batchIdsByContact = new Map<number, Set<string>>();
      for (const item of itemRows) {
        const contactId = Number(item.contact_id);
        const batchIds = batchIdsByContact.get(contactId) ?? new Set<string>();
        batchIds.add(item.batch_id);
        batchIdsByContact.set(contactId, batchIds);
      }

      for (const contactIds of chunks(Array.from(batchIdsByContact.keys()), CONTACT_CHUNK_SIZE)) {
        const { data: contacts, error } = await supabase
          .from("contacts_master")
          .select("id, record_date")
          .in("id", contactIds);
        if (error) throw error;
        for (const contact of contacts ?? []) {
          const date = String(contact.record_date || "").slice(0, 10);
          if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
          for (const batchId of batchIdsByContact.get(Number(contact.id)) ?? []) {
            dataDatesByBatch.get(batchId)?.add(date);
          }
        }
      }
    }

    const userIds = Array.from(
      new Set(
        (batches ?? [])
          .flatMap((batch: any) => [batch.created_by, batch.undone_by])
          .filter(Boolean)
      )
    );

    const profileMap = new Map<string, string>();
    if (userIds.length > 0) {
      const { data: profiles } = await supabase
        .from("profiles")
        .select("id, full_name, email")
        .in("id", userIds);

      (profiles ?? []).forEach((profile: any) => {
        profileMap.set(
          profile.id,
          profile.full_name?.trim() || profile.email?.trim() || "Admin User"
        );
      });
    }

    return NextResponse.json({
      success: true,
      batches: (batches ?? []).map((batch: any) => {
        const { filter_snapshot: _filterSnapshot, ...publicBatch } = batch;
        return {
          ...publicBatch,
          data_dates: Array.from(dataDatesByBatch.get(batch.id) ?? []).sort(),
          created_by_name: batch.created_by
            ? profileMap.get(batch.created_by) || "Admin User"
            : "System",
          undone_by_name: batch.undone_by
            ? profileMap.get(batch.undone_by) || "Admin User"
            : null,
        };
      }),
    });
  } catch (error) {
    console.error("allocation-history API error:", error);
    return NextResponse.json(
      {
        success: false,
        message: error instanceof Error ? error.message : "Unable to load allocation history.",
      },
      { status: 500 }
    );
  }
}
