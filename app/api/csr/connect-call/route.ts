import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/timeout-client";

const ACTIVE_CALL_STATUSES = ["REQUESTED", "DIALING", "RINGING", "CONNECTED"];
const HISTORY_CALL_STATUSES = ["ENDED", "FAILED"];

function envClients(authHeader: string) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const service = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !anon || !service) return null;

  const caller = createClient(url, anon, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const admin = createClient(url, service, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  return { caller, admin };
}

async function getAuthorizedContext(request: NextRequest) {
  const authHeader = request.headers.get("authorization");

  if (!authHeader?.startsWith("Bearer ")) {
    return {
      error: NextResponse.json(
        { success: false, message: "Unauthorized." },
        { status: 401 }
      ),
    };
  }

  const clients = envClients(authHeader);

  if (!clients) {
    return {
      error: NextResponse.json(
        { success: false, message: "Missing Supabase environment variables." },
        { status: 500 }
      ),
    };
  }

  const { caller, admin } = clients;
  const {
    data: { user },
    error: authError,
  } = await caller.auth.getUser();

  if (authError || !user) {
    return {
      error: NextResponse.json(
        { success: false, message: "Unauthorized." },
        { status: 401 }
      ),
    };
  }

  const { data: profile, error: profileError } = await admin
    .from("profiles")
    .select("id, role, is_active, email, full_name")
    .eq("id", user.id)
    .single();

  if (profileError || !profile || profile.is_active === false) {
    return {
      error: NextResponse.json(
        { success: false, message: "Your user profile is inactive or unavailable." },
        { status: 403 }
      ),
    };
  }

  const role = String(profile.role ?? "").toLowerCase();

  if (!["csr", "admin", "superadmin"].includes(role)) {
    return {
      error: NextResponse.json(
        { success: false, message: "You do not have permission to use Connect calling." },
        { status: 403 }
      ),
    };
  }

  return { caller, admin, user, profile, role, error: null };
}

async function getContact(admin: any, contactId: number) {
  const { data, error } = await admin
    .from("contacts_master")
    .select("id, assigned_to, contact_number, customer_name")
    .eq("id", contactId)
    .single();

  if (error) return null;
  return data;
}

async function getActivePhoneSession(admin: any, csrId: string) {
  const { data, error } = await admin
    .from("csr_phone_sessions")
    .select("id, csr_id, device_name, status, fcm_token, connected_at, last_seen_at")
    .eq("csr_id", csrId)
    .eq("status", "ACTIVE")
    .order("connected_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) throw error;
  return data ?? null;
}

async function getLatestCallSession(
  admin: any,
  csrId: string,
  phoneSessionId: string,
  contactId: number
) {
  const { data, error } = await admin
    .from("phone_call_sessions")
    .select(
      "id, phone_session_id, contact_id, phone_number, status, dialed_at, ringing_at, connected_at, ended_at, duration_seconds, end_reason, error_message, created_at, updated_at"
    )
    .eq("csr_id", csrId)
    .eq("phone_session_id", phoneSessionId)
    .eq("contact_id", contactId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) throw error;
  return data ?? null;
}

async function getCallHistory(admin: any, csrId: string, contactId: number) {
  const { data, error } = await admin
    .from("phone_call_sessions")
    .select(
      "id, phone_session_id, contact_id, phone_number, status, dialed_at, ringing_at, connected_at, ended_at, duration_seconds, end_reason, error_message, created_at, updated_at"
    )
    .eq("csr_id", csrId)
    .eq("contact_id", contactId)
    .in("status", HISTORY_CALL_STATUSES)
    .order("created_at", { ascending: false })
    .limit(10);

  if (error) throw error;
  return data ?? [];
}

async function getCurrentActiveCall(admin: any, csrId: string, phoneSessionId: string) {
  const { data, error } = await admin
    .from("phone_call_sessions")
    .select(
      "id, phone_session_id, contact_id, phone_number, status, dialed_at, ringing_at, connected_at, ended_at, created_at, updated_at"
    )
    .eq("csr_id", csrId)
    .eq("phone_session_id", phoneSessionId)
    .in("status", ACTIVE_CALL_STATUSES)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) throw error;
  return data ?? null;
}

export async function GET(request: NextRequest) {
  const context = await getAuthorizedContext(request);
  if (context.error) return context.error;

  const { admin, user, role } = context as any;

  try {
    const contactId = Number(request.nextUrl.searchParams.get("contact_id"));

    if (!Number.isFinite(contactId)) {
      return NextResponse.json(
        { success: false, message: "Invalid contact." },
        { status: 400 }
      );
    }

    const contact = await getContact(admin, contactId);

    if (!contact) {
      return NextResponse.json(
        { success: false, message: "Contact not found." },
        { status: 404 }
      );
    }

    if (role === "csr" && contact.assigned_to !== user.id) {
      return NextResponse.json(
        { success: false, message: "You can only call your own assigned contacts." },
        { status: 403 }
      );
    }

    const phoneSession = await getActivePhoneSession(admin, user.id);
    const callHistoryPromise = getCallHistory(admin, user.id, contactId);

    if (!phoneSession) {
      const callHistory = await callHistoryPromise;

      return NextResponse.json({
        success: true,
        phone_connected: false,
        phone_session: null,
        call_session: null,
        active_call: false,
        call_history: callHistory,
      });
    }

    const [callSession, callHistory] = await Promise.all([
      getLatestCallSession(admin, user.id, phoneSession.id, contactId),
      callHistoryPromise,
    ]);

    const phoneConnected = Boolean(phoneSession.id && phoneSession.fcm_token);
    const activeCall = Boolean(
      callSession && ACTIVE_CALL_STATUSES.includes(String(callSession.status))
    );

    return NextResponse.json({
      success: true,
      phone_connected: phoneConnected,
      phone_session: {
        id: phoneSession.id,
        device_name: phoneSession.device_name,
        connected_at: phoneSession.connected_at,
        last_seen_at: phoneSession.last_seen_at,
        has_fcm_token: Boolean(phoneSession.fcm_token),
      },
      call_session: callSession,
      active_call: activeCall,
      call_history: callHistory,
    });
  } catch (error: any) {
    console.error("csr connect-call GET error", error);

    return NextResponse.json(
      {
        success: false,
        message: error?.message || error?.details || "Unable to read Connect status.",
      },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  const context = await getAuthorizedContext(request);
  if (context.error) return context.error;

  const { admin, user, profile, role } = context as any;

  try {
    const body = await request.json();
    const contactId = Number(body?.contact_id);
    const action = String(body?.action ?? "").trim().toUpperCase();

    if (!Number.isFinite(contactId)) {
      return NextResponse.json(
        { success: false, message: "Invalid contact." },
        { status: 400 }
      );
    }

    if (!["DIAL", "END_CALL"].includes(action)) {
      return NextResponse.json(
        { success: false, message: "Invalid Connect action." },
        { status: 400 }
      );
    }

    const contact = await getContact(admin, contactId);

    if (!contact) {
      return NextResponse.json(
        { success: false, message: "Contact not found." },
        { status: 404 }
      );
    }

    if (role === "csr" && contact.assigned_to !== user.id) {
      return NextResponse.json(
        { success: false, message: "You can only call your own assigned contacts." },
        { status: 403 }
      );
    }

    const phoneSession = await getActivePhoneSession(admin, user.id);

    if (!phoneSession) {
      return NextResponse.json(
        {
          success: false,
          message: "Connect phone is not connected. Open Connect on your phone and connect first.",
        },
        { status: 409 }
      );
    }

    if (!phoneSession.fcm_token) {
      return NextResponse.json(
        {
          success: false,
          message: "Connect phone is online but push registration is not ready. Reopen Connect on the phone.",
        },
        { status: 409 }
      );
    }

    const currentActiveCall = await getCurrentActiveCall(admin, user.id, phoneSession.id);

    if (action === "DIAL") {
      const phoneNumber = String(contact.contact_number ?? "").trim();

      if (!phoneNumber) {
        return NextResponse.json(
          { success: false, message: "This contact does not have a phone number." },
          { status: 400 }
        );
      }

      if (currentActiveCall) {
        return NextResponse.json(
          {
            success: false,
            message: "A Connect call is already active on this phone. End it before starting another call.",
            active_call: currentActiveCall,
          },
          { status: 409 }
        );
      }
    }

    if (action === "END_CALL") {
      if (!currentActiveCall) {
        return NextResponse.json(
          { success: false, message: "There is no active Connect call to end." },
          { status: 409 }
        );
      }

      if (
        currentActiveCall.contact_id != null &&
        Number(currentActiveCall.contact_id) !== contactId
      ) {
        return NextResponse.json(
          {
            success: false,
            message: "The active Connect call belongs to a different contact.",
          },
          { status: 409 }
        );
      }
    }

    const phoneNumber =
      action === "DIAL" ? String(contact.contact_number ?? "").trim() : null;

    const commandPayload = {
      csr_id: user.id,
      phone_session_id: phoneSession.id,
      contact_id: contactId,
      command: action,
      phone_number: phoneNumber,
      status: "PENDING",
    };

    const { data: command, error: commandError } = await admin
      .from("phone_call_commands")
      .insert(commandPayload)
      .select("id, command, status, phone_number, phone_session_id, contact_id, created_at")
      .single();

    if (commandError || !command) {
      throw commandError || new Error("Unable to create Connect command.");
    }

    const pushMessage = action === "DIAL" ? "NEW_CALL_COMMAND" : "END_CALL_COMMAND";
    const csrEmail = String(profile.email ?? user.email ?? "").trim();

    if (!csrEmail) {
      await admin
        .from("phone_call_commands")
        .update({
          status: "FAILED",
          error_message: "CSR email unavailable for FCM push.",
          completed_at: new Date().toISOString(),
        })
        .eq("id", command.id);

      return NextResponse.json(
        { success: false, message: "CSR email is unavailable for Connect push." },
        { status: 500 }
      );
    }

    const { data: pushData, error: pushError } = await admin.functions.invoke(
      "send-connect-push",
      {
        body: {
          email: csrEmail,
          type: "COMMAND_AVAILABLE",
          message: pushMessage,
          command_id: command.id,

          // Fast-path payload. The current Android version may ignore these
          // until ConnectMessagingService is upgraded, so this remains
          // backward-compatible with the working command-id flow.
          command: action,
          phone_number: phoneNumber,
          contact_id: contactId,
          phone_session_id: phoneSession.id,
        },
      }
    );

    const pushSucceeded = !pushError && pushData?.success !== false;

    if (!pushSucceeded) {
      const failureMessage =
        pushData?.error ||
        pushData?.message ||
        pushError?.message ||
        "Unable to send Connect push notification.";

      await admin
        .from("phone_call_commands")
        .update({
          status: "FAILED",
          error_message: failureMessage,
          completed_at: new Date().toISOString(),
        })
        .eq("id", command.id);

      return NextResponse.json(
        { success: false, message: failureMessage, command_id: command.id },
        { status: 502 }
      );
    }

    return NextResponse.json({
      success: true,
      command_id: command.id,
      command: action,
      phone_session_id: phoneSession.id,
      device_name: phoneSession.device_name,
      push: pushData ?? null,
    });
  } catch (error: any) {
    console.error("csr connect-call POST error", error);

    return NextResponse.json(
      {
        success: false,
        message: error?.message || error?.details || "Connect call command failed.",
      },
      { status: 500 }
    );
  }
}
