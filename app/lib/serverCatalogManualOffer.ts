import { randomUUID } from "node:crypto";
import { offerPriceFromAmount } from "./catalogOfferPrice";
import { sanitizeCoverImageUrl } from "./catalogSourceOfferCoverImage";
import { buildSourceOfferSearchFields } from "./catalogSourceOfferSearchFields";
import { SOURCE_OFFER_DRAFT_SELECT_COLS } from "./catalogSourceOfferDbColumns";
import type { CatalogSourceOfferInput } from "./catalogSourceOfferTypes";
import {
  SOURCE_OFFER_REJECT_LABELS,
  validateSourceOfferInput,
} from "./catalogSourceOfferValidation";
import { CATALOG_CATEGORY_SEED } from "./catalogTypes";
import { isValidPhone, normalizePhone } from "./identity";
import { parseMaxProfileUrl, telHrefFromPhone } from "./listingPublicContact";
import { getPool } from "./pgPool";
import { publishSourceOfferDrafts } from "./serverCatalogSourceOfferStore";

const ORIGIN = "manual";
const TITLE_MAX = 200;
const SNIPPET_MAX = 280;

export type ManualOfferWrite = {
  title: string;
  description: string;
  categorySlug: string;
  city: string;
  priceAmount: number | null;
  companyName: string;
  sellerName: string;
  imageUrls: string[];
  contactPhone: string;
  contactPhonePublic: boolean;
  contactMaxUrl: string;
  contactMaxPublic: boolean;
};

export type ManualOfferAdminItem = {
  id: number;
  status: string;
  title: string;
  description: string;
  categorySlug: string;
  city: string;
  priceAmount: number | null;
  priceText: string | null;
  companyName: string;
  sellerName: string;
  imageUrls: string[];
  contactPhone: string;
  contactPhonePublic: boolean;
  contactMaxUrl: string;
  contactMaxPublic: boolean;
  publishedOfferId: number | null;
};

type DraftQueryRow = {
  id: number;
  status: string;
  title: string;
  price_amount: number | null;
  price_text: string | null;
  city: string;
  category_slug: string;
  company_name: string;
  seller_name: string;
  source_url: string;
  short_snippet: string;
  cover_image_url: string | null;
  published_offer_id: number | null;
  raw_payload: Record<string, unknown> | null;
};

function categoryAllowed(slug: string): boolean {
  return CATALOG_CATEGORY_SEED.some((c) => c.slug === slug);
}

function cleanImages(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    const url = sanitizeCoverImageUrl(item);
    if (!url || out.includes(url)) continue;
    out.push(url);
    if (out.length >= 8) break;
  }
  return out;
}

export function parseManualOfferWrite(body: Record<string, unknown>): { ok: true; value: ManualOfferWrite } | { ok: false; message: string } {
  const title = String(body.title ?? "").trim().slice(0, TITLE_MAX);
  if (title.length <= 8) {
    return { ok: false, message: "Название должно быть длиннее 8 символов" };
  }
  const categorySlug = String(body.categorySlug ?? "").trim();
  if (!categoryAllowed(categorySlug)) {
    return { ok: false, message: "Выберите категорию каталога" };
  }
  const description = String(body.description ?? "").trim().slice(0, SNIPPET_MAX);
  const city = String(body.city ?? "").trim().slice(0, 120);
  const companyName = String(body.companyName ?? "").trim().slice(0, 120);
  const sellerName = String(body.sellerName ?? "").trim().slice(0, 120);
  const priceRaw = body.priceAmount;
  let priceAmount: number | null = null;
  if (priceRaw !== null && priceRaw !== undefined && String(priceRaw).trim() !== "") {
    const n = Number(priceRaw);
    if (!Number.isFinite(n) || n <= 0) return { ok: false, message: "Укажите цену больше нуля или оставьте поле пустым" };
    priceAmount = Math.round(n);
  }
  const phoneRaw = String(body.contactPhone ?? "").trim();
  const contactPhonePublic = body.contactPhonePublic === true;
  const contactMaxPublic = body.contactMaxPublic === true;
  let contactPhone = "";
  if (phoneRaw) {
    if (!isValidPhone(phoneRaw)) return { ok: false, message: "Введите корректный номер телефона" };
    contactPhone = normalizePhone(phoneRaw);
  } else if (contactPhonePublic) {
    return { ok: false, message: "Чтобы показать телефон, укажите номер" };
  }
  const maxRaw = String(body.contactMaxUrl ?? "").trim();
  let contactMaxUrl = "";
  if (maxRaw) {
    const parsed = parseMaxProfileUrl(maxRaw);
    if (!parsed) return { ok: false, message: "Ссылка MAX должна вести на https://max.ru" };
    contactMaxUrl = parsed;
  } else if (contactMaxPublic) {
    return { ok: false, message: "Чтобы показать MAX, укажите ссылку на профиль" };
  }
  return {
    ok: true,
    value: {
      title,
      description,
      categorySlug,
      city,
      priceAmount,
      companyName,
      sellerName,
      imageUrls: cleanImages(body.imageUrls),
      contactPhone,
      contactPhonePublic,
      contactMaxUrl,
      contactMaxPublic,
    },
  };
}

function payloadFor(value: ManualOfferWrite): Record<string, unknown> {
  return {
    origin: ORIGIN,
    manualImageUrls: value.imageUrls,
    contactPhone: value.contactPhone,
    contactPhonePublic: value.contactPhonePublic,
    contactMaxUrl: value.contactMaxUrl,
    contactMaxPublic: value.contactMaxPublic,
    priceSource: "manual",
  };
}

function rowToAdmin(row: DraftQueryRow): ManualOfferAdminItem {
  const raw = row.raw_payload ?? {};
  const images = cleanImages(raw.manualImageUrls);
  const cover = sanitizeCoverImageUrl(row.cover_image_url);
  const imageUrls = images.length > 0 ? images : cover ? [cover] : [];
  return {
    id: row.id,
    status: row.status,
    title: row.title,
    description: row.short_snippet,
    categorySlug: row.category_slug,
    city: row.city,
    priceAmount: row.price_amount,
    priceText: row.price_text,
    companyName: row.company_name,
    sellerName: row.seller_name,
    imageUrls,
    contactPhone: typeof raw.contactPhone === "string" ? raw.contactPhone : "",
    contactPhonePublic: raw.contactPhonePublic === true,
    contactMaxUrl: typeof raw.contactMaxUrl === "string" ? raw.contactMaxUrl : "",
    contactMaxPublic: raw.contactMaxPublic === true,
    publishedOfferId: row.published_offer_id,
  };
}

function inputFromWrite(value: ManualOfferWrite, sourceUrl: string): CatalogSourceOfferInput {
  const price = offerPriceFromAmount(value.priceAmount);
  return {
    title: value.title,
    price: price.price,
    priceAmount: price.priceAmount,
    priceText: price.priceText,
    city: value.city,
    region: "",
    categorySlug: value.categorySlug,
    companyName: value.companyName,
    sellerName: value.sellerName || value.companyName,
    brand: null,
    oemCodes: [],
    articleCodes: [],
    sourceName: "other",
    sourceUrl,
    shortSnippet: value.description || value.title,
    offerType: "other",
    coverImageUrl: value.imageUrls[0] ?? null,
    confidenceScore: 1,
    rawPayload: payloadFor(value),
  };
}

const ADMIN_COLS = `
  id, status, title, price_amount, price_text, city, category_slug, company_name, seller_name,
  source_url, short_snippet, cover_image_url, published_offer_id, raw_payload
`;

export async function listManualSourceOffers(): Promise<ManualOfferAdminItem[]> {
  const pool = getPool();
  const { rows } = await pool.query<DraftQueryRow>(
    `SELECT ${ADMIN_COLS} FROM catalog_source_offer_import_drafts
     WHERE COALESCE(raw_payload->>'origin', '') = $1
     ORDER BY updated_at DESC
     LIMIT 200`,
    [ORIGIN],
  );
  return rows.map(rowToAdmin);
}

export async function getManualSourceOffer(id: number): Promise<ManualOfferAdminItem | null> {
  const pool = getPool();
  const { rows } = await pool.query<DraftQueryRow>(
    `SELECT ${ADMIN_COLS} FROM catalog_source_offer_import_drafts
     WHERE id = $1 AND COALESCE(raw_payload->>'origin', '') = $2`,
    [id, ORIGIN],
  );
  return rows[0] ? rowToAdmin(rows[0]) : null;
}

async function syncPublishedRow(draftId: number, publishedId: number, input: CatalogSourceOfferInput): Promise<void> {
  const pool = getPool();
  const search = buildSourceOfferSearchFields(input);
  await pool.query(
    `UPDATE catalog_source_offers SET
       title = $3, price = $4, price_amount = $5, price_text = $6,
       city = $7, category_slug = $8, company_name = $9, seller_name = $10,
       short_snippet = $11, cover_image_url = $12,
       title_search = $13, company_search = $14, city_search = $15, updated_at = NOW()
     WHERE id = $1 AND draft_id = $2`,
    [
      publishedId,
      draftId,
      input.title,
      input.price,
      input.priceAmount,
      input.priceText,
      input.city,
      input.categorySlug,
      input.companyName,
      input.sellerName,
      input.shortSnippet,
      input.coverImageUrl,
      search.titleSearch,
      search.companySearch,
      search.citySearch,
    ],
  );
}

export async function createManualSourceOffer(value: ManualOfferWrite): Promise<ManualOfferAdminItem> {
  const pool = getPool();
  const sourceUrl = `https://haliwali.ru/manual-offer/${randomUUID()}`;
  const input = inputFromWrite(value, sourceUrl);
  const search = buildSourceOfferSearchFields(input);
  const { rows } = await pool.query<DraftQueryRow>(
    `INSERT INTO catalog_source_offer_import_drafts (
       status, offer_type, title, price, price_amount, price_text, city, region, category_slug,
       company_name, seller_name, brand, oem_codes, article_codes, source_name, source_url,
       short_snippet, cover_image_url, confidence_score,
       title_search, brand_search, oem_search, company_search, city_search, raw_payload
     ) VALUES (
       'draft', $1, $2, $3, $4, $5, $6, '', $7,
       $8, $9, NULL, '[]'::jsonb, '[]'::jsonb, 'other', $10,
       $11, $12, 1,
       $13, '', '', $14, $15, $16::jsonb
     )
     RETURNING ${ADMIN_COLS}`,
    [
      input.offerType,
      input.title,
      input.price,
      input.priceAmount,
      input.priceText,
      input.city,
      input.categorySlug,
      input.companyName,
      input.sellerName,
      input.sourceUrl,
      input.shortSnippet,
      input.coverImageUrl,
      search.titleSearch,
      search.companySearch,
      search.citySearch,
      JSON.stringify(input.rawPayload ?? {}),
    ],
  );
  const row = rows[0];
  if (!row) throw new Error("manual_offer_insert_failed");
  return rowToAdmin(row);
}

export async function updateManualSourceOffer(id: number, value: ManualOfferWrite): Promise<ManualOfferAdminItem | null> {
  const pool = getPool();
  const { rows: currentRows } = await pool.query<DraftQueryRow>(
    `SELECT ${ADMIN_COLS} FROM catalog_source_offer_import_drafts
     WHERE id = $1 AND COALESCE(raw_payload->>'origin', '') = $2`,
    [id, ORIGIN],
  );
  const current = currentRows[0];
  if (!current || current.status === "rejected" || current.status === "duplicate") return null;
  const input = inputFromWrite(value, current.source_url);
  const search = buildSourceOfferSearchFields(input);
  const { rows } = await pool.query<DraftQueryRow>(
    `UPDATE catalog_source_offer_import_drafts SET
       title = $3, price = $4, price_amount = $5, price_text = $6,
       city = $7, category_slug = $8, company_name = $9, seller_name = $10,
       short_snippet = $11, cover_image_url = $12,
       title_search = $13, company_search = $14, city_search = $15,
       raw_payload = $16::jsonb, updated_at = NOW()
     WHERE id = $1 AND COALESCE(raw_payload->>'origin', '') = $2
     RETURNING ${ADMIN_COLS}`,
    [
      id,
      ORIGIN,
      input.title,
      input.price,
      input.priceAmount,
      input.priceText,
      input.city,
      input.categorySlug,
      input.companyName,
      input.sellerName,
      input.shortSnippet,
      input.coverImageUrl,
      search.titleSearch,
      search.companySearch,
      search.citySearch,
      JSON.stringify(input.rawPayload ?? {}),
    ],
  );
  const row = rows[0];
  if (!row) return null;
  if (row.status === "published" && row.published_offer_id) {
    await syncPublishedRow(row.id, row.published_offer_id, input);
  }
  return rowToAdmin(row);
}

export async function publishManualSourceOffer(id: number): Promise<{ ok: true; item: ManualOfferAdminItem } | { ok: false; message: string }> {
  const pool = getPool();
  const { rows } = await pool.query<DraftQueryRow & { region: string; source_name: string; confidence_score: number }>(
    `SELECT ${SOURCE_OFFER_DRAFT_SELECT_COLS} FROM catalog_source_offer_import_drafts
     WHERE id = $1 AND COALESCE(raw_payload->>'origin', '') = $2`,
    [id, ORIGIN],
  );
  const row = rows[0];
  if (!row) return { ok: false, message: "Предложение не найдено" };
  if (row.status === "published" && row.published_offer_id) {
    const item = await getManualSourceOffer(id);
    if (!item) return { ok: false, message: "Предложение не найдено" };
    return { ok: true, item };
  }
  const price = offerPriceFromAmount(row.price_amount);
  const raw = row.raw_payload ?? {};
  const images = cleanImages(raw.manualImageUrls);
  const input: CatalogSourceOfferInput = {
    title: row.title,
    price: price.price,
    priceAmount: price.priceAmount,
    priceText: price.priceText,
    city: row.city,
    region: "",
    categorySlug: row.category_slug,
    companyName: row.company_name,
    sellerName: row.seller_name,
    brand: null,
    oemCodes: [],
    articleCodes: [],
    sourceName: "other",
    sourceUrl: row.source_url,
    shortSnippet: row.short_snippet || row.title,
    offerType: "other",
    coverImageUrl: images[0] ?? sanitizeCoverImageUrl(row.cover_image_url),
    confidenceScore: 1,
    rawPayload: raw,
  };
  const check = validateSourceOfferInput(input);
  if (!check.ok) {
    return { ok: false, message: SOURCE_OFFER_REJECT_LABELS[check.reason] };
  }
  if (!input.city.trim()) {
    return { ok: false, message: "Укажите город перед публикацией" };
  }
  await publishSourceOfferDrafts([id]);
  const item = await getManualSourceOffer(id);
  if (!item || item.status !== "published") {
    return { ok: false, message: "Не удалось опубликовать предложение" };
  }
  return { ok: true, item };
}

export async function unpublishManualSourceOffer(id: number): Promise<ManualOfferAdminItem | null> {
  const pool = getPool();
  const current = await getManualSourceOffer(id);
  if (!current) return null;
  if (current.publishedOfferId) {
    await pool.query(`DELETE FROM catalog_source_offers WHERE id = $1 AND draft_id = $2`, [
      current.publishedOfferId,
      id,
    ]);
  }
  await pool.query(
    `UPDATE catalog_source_offer_import_drafts
     SET status = 'saved', published_offer_id = NULL, updated_at = NOW()
     WHERE id = $1 AND COALESCE(raw_payload->>'origin', '') = $2`,
    [id, ORIGIN],
  );
  return getManualSourceOffer(id);
}

export async function deleteManualSourceOffer(id: number): Promise<boolean> {
  const pool = getPool();
  const current = await getManualSourceOffer(id);
  if (!current) return false;
  await pool.query(`DELETE FROM catalog_source_offers WHERE draft_id = $1`, [id]);
  const { rowCount } = await pool.query(
    `DELETE FROM catalog_source_offer_import_drafts
     WHERE id = $1 AND COALESCE(raw_payload->>'origin', '') = $2`,
    [id, ORIGIN],
  );
  return (rowCount ?? 0) > 0;
}

export type ManualOfferPublicContacts = {
  manual: boolean;
  imageUrls: string[];
  phoneAvailable: boolean;
  maxAvailable: boolean;
};

export async function getManualOfferPublicContacts(publishedId: number): Promise<ManualOfferPublicContacts> {
  const pool = getPool();
  const { rows } = await pool.query<{ raw_payload: Record<string, unknown> | null; cover_image_url: string | null }>(
    `SELECT d.raw_payload, o.cover_image_url
     FROM catalog_source_offers o
     JOIN catalog_source_offer_import_drafts d ON d.id = o.draft_id
     WHERE o.id = $1 AND COALESCE(d.raw_payload->>'origin', '') = $2`,
    [publishedId, ORIGIN],
  );
  const row = rows[0];
  if (!row) return { manual: false, imageUrls: [], phoneAvailable: false, maxAvailable: false };
  const raw = row.raw_payload ?? {};
  const images = cleanImages(raw.manualImageUrls);
  const cover = sanitizeCoverImageUrl(row.cover_image_url);
  return {
    manual: true,
    imageUrls: images.length > 0 ? images : cover ? [cover] : [],
    phoneAvailable: raw.contactPhonePublic === true && isValidPhone(String(raw.contactPhone ?? "")),
    maxAvailable: raw.contactMaxPublic === true && Boolean(parseMaxProfileUrl(String(raw.contactMaxUrl ?? ""))),
  };
}

export async function revealManualOfferContact(
  publishedId: number,
  kind: "phone" | "max",
): Promise<{ phone?: string; tel?: string; maxUrl?: string } | null> {
  const pool = getPool();
  const { rows } = await pool.query<{ raw_payload: Record<string, unknown> | null }>(
    `SELECT d.raw_payload
     FROM catalog_source_offers o
     JOIN catalog_source_offer_import_drafts d ON d.id = o.draft_id
     WHERE o.id = $1 AND COALESCE(d.raw_payload->>'origin', '') = $2`,
    [publishedId, ORIGIN],
  );
  const raw = rows[0]?.raw_payload;
  if (!raw) return null;
  if (kind === "phone") {
    if (raw.contactPhonePublic !== true) return null;
    const phone = typeof raw.contactPhone === "string" ? raw.contactPhone : "";
    if (!isValidPhone(phone)) return null;
    const normalized = normalizePhone(phone);
    return { phone: normalized, tel: telHrefFromPhone(normalized) };
  }
  if (raw.contactMaxPublic !== true) return null;
  const maxUrl = parseMaxProfileUrl(typeof raw.contactMaxUrl === "string" ? raw.contactMaxUrl : "");
  if (!maxUrl) return null;
  return { maxUrl };
}
