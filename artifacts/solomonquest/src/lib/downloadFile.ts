import { supabase } from "@/lib/supabase";

/** Saves a file the API makes (a CSV) under its own name. Throws when it couldn't be made. */
export async function downloadFile(url: string, fallbackName: string): Promise<void> {
  const { data } = await supabase.auth.getSession();
  const res = await fetch(url, { headers: { Authorization: `Bearer ${data.session?.access_token ?? ""}` } });
  if (!res.ok) throw new Error(String(res.status));
  const name = /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") ?? "")?.[1] ?? fallbackName;
  const blobUrl = URL.createObjectURL(await res.blob());
  const a = document.createElement("a");
  a.href = blobUrl;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(blobUrl);
}
