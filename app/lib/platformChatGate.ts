import { NextResponse } from "next/server";
import { adminPrivilegesActive } from "./serverAdminSession";
import {
  isPublicChatEnabled,
  PLATFORM_CHAT_DISABLED_MESSAGE,
} from "./platformMode";

/**
 * When public chat is disabled, only privileged admins may use chat APIs.
 * Returns a 403 response to send, or null if the request may proceed.
 */
export async function denyIfPublicChatDisabledForCaller(): Promise<NextResponse | null> {
  if (isPublicChatEnabled()) return null;
  if (await adminPrivilegesActive()) return null;
  return NextResponse.json(
    { error: "CHAT_DISABLED", message: PLATFORM_CHAT_DISABLED_MESSAGE },
    { status: 403 },
  );
}
