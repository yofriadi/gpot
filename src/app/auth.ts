/** Client-side session check (same-origin fetch carries the cookie). */
export async function getMeClientSide(): Promise<{
  id: number;
  email: string;
  name: string;
  role: "admin" | "customer";
} | null> {
  try {
    const res = await fetch("/api/auth/me", { credentials: "same-origin" });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}
