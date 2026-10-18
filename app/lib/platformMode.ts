/**
 * Central platform mode flags for admin-managed vs open marketplace.
 *
 * Env (string "true"/"1" = on, "false"/"0" = off).
 * Defaults are restrictive (admin-managed) so production stays closed until
 * PUBLIC_* flags are explicitly set to true to restore the open marketplace.
 *
 * Server routes MUST call these helpers — never rely on UI alone.
 */

function parseEnvBool(raw: string | undefined, defaultValue: boolean): boolean {
  if (raw === undefined || raw.trim() === "") return defaultValue;
  const v = raw.trim().toLowerCase();
  if (v === "1" || v === "true" || v === "yes" || v === "on") return true;
  if (v === "0" || v === "false" || v === "no" || v === "off") return false;
  return defaultValue;
}

/** Public account registration (OTP signup). */
export function isPublicRegistrationEnabled(): boolean {
  return parseEnvBool(process.env.PUBLIC_REGISTRATION_ENABLED, false);
}

/** Non-admin users may create/edit listings via public APIs. */
export function isPublicPostingEnabled(): boolean {
  return parseEnvBool(process.env.PUBLIC_POSTING_ENABLED, false);
}

/** Non-admin users may use marketplace chat/messaging APIs. */
export function isPublicChatEnabled(): boolean {
  return parseEnvBool(process.env.PUBLIC_CHAT_ENABLED, false);
}

export type PlatformModeSnapshot = {
  publicRegistrationEnabled: boolean;
  publicPostingEnabled: boolean;
  publicChatEnabled: boolean;
};

export function getPlatformModeSnapshot(): PlatformModeSnapshot {
  return {
    publicRegistrationEnabled: isPublicRegistrationEnabled(),
    publicPostingEnabled: isPublicPostingEnabled(),
    publicChatEnabled: isPublicChatEnabled(),
  };
}

export const PLATFORM_REGISTRATION_DISABLED_MESSAGE =
  "Регистрация временно отключена. Размещение объявлений выполняется администратором.";

export const PLATFORM_POSTING_DISABLED_MESSAGE =
  "Публикация объявлений временно доступна только администратору.";

export const PLATFORM_CHAT_DISABLED_MESSAGE =
  "Сообщения временно отключены. Свяжитесь с автором через контакты в объявлении.";
