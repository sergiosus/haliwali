/**
 * Server-only defaults for the site owner's own listings.
 * Applied only when an administrator explicitly chooses them in the form.
 * Never imported by public pages. Values come from the server environment.
 */

export type OwnerDefaultContact = {
  name: string;
  phone: string;
  maxUrl: string;
};

export function getOwnerDefaultContact(): OwnerDefaultContact {
  return {
    name: (process.env.OWNER_PUBLIC_CONTACT_NAME ?? "").trim(),
    phone: (process.env.OWNER_PUBLIC_CONTACT_PHONE ?? "").trim(),
    maxUrl: (process.env.OWNER_PUBLIC_CONTACT_MAX_URL ?? "").trim(),
  };
}
