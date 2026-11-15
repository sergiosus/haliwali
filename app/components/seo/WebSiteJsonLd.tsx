import { websiteJsonLd } from "../../lib/seoSchema";
import { serializeJsonLdForScript } from "../../lib/jsonLd";

export function WebSiteJsonLd() {
  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: serializeJsonLdForScript(websiteJsonLd()) }}
    />
  );
}
