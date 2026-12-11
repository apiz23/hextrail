import { redirect } from "next/navigation";

/**
 * Backwards-compatible alias for the old marketing URL. `/` is the landing
 * page now, so keep existing links and bookmarks working with a redirect.
 */
export default function LegacyLandingPage() {
  redirect("/");
}
