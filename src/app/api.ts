export interface Me {
  id: number;
  email: string;
  name: string;
  role: "admin" | "customer";
}

export interface UserRow {
  id: number;
  email: string;
  name: string;
  role: string;
  createdAt: string;
}

export type LinkType = "source" | "gp_share";
export type SourceStatus = "backing_up" | "backed_up" | "cancelled";

export interface ShareLinkRef {
  id: number;
  title: string;
  url: string;
}

/** A source link row in the admin source-centric list. */
export interface LinkRow {
  id: number;
  type: LinkType;
  url: string;
  title: string;
  note: string | null;
  status: SourceStatus | null;
  customerId: number | null;
  customer: { id: number; name: string | null; email: string | null } | null;
  shareLinks: ShareLinkRef[];
  createdAt: string;
  updatedAt: string;
}

/** Bare DB row returned by link create/update (list endpoint enriches more). */
export interface LinkMutationResult {
  id: number;
  type: LinkType;
  url: string;
  title: string;
  note: string | null;
  status: SourceStatus | null;
  customerId: number | null;
  sourceLinkId: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface AuditEntry {
  id: number;
  action: string;
  entityType: string;
  entityId: string;
  detail: string | null;
  createdAt: string;
  actorEmail: string | null;
  actorName: string | null;
}

export interface MySource {
  id: number;
  url: string;
  title: string;
  note: string | null;
  status: SourceStatus;
  createdAt: string;
  shareLinks: ShareLinkRef[];
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    credentials: "same-origin",
    headers: init?.body ? { "Content-Type": "application/json" } : undefined,
    ...init,
  });
  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body?.error) message = body.error;
    } catch {
      /* keep default */
    }
    throw new ApiError(res.status, message);
  }
  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

export const api = {
  me: () => request<Me>("/api/auth/me"),
  login: (email: string) =>
    request<Me>("/api/auth/login", { method: "POST", body: JSON.stringify({ email }) }),
  logout: () => request<{ ok: boolean }>("/api/auth/logout", { method: "POST" }),

  users: () => request<{ users: UserRow[] }>("/api/users"),
  createUser: (email: string, name: string) =>
    request<UserRow>("/api/users", { method: "POST", body: JSON.stringify({ email, name }) }),
  updateUser: (id: number, name: string) =>
    request<UserRow>(`/api/users/${id}`, { method: "PATCH", body: JSON.stringify({ name }) }),

  links: (params?: {
    status?: SourceStatus;
    customer?: number;
    includeCancelled?: boolean;
    before?: string;
  }) => {
    const search = new URLSearchParams();
    if (params?.status) search.set("status", params.status);
    if (params?.customer) search.set("customer", String(params.customer));
    if (params?.includeCancelled) search.set("include_cancelled", "true");
    if (params?.before) search.set("before", params.before);
    const qs = search.toString();
    return request<{ links: LinkRow[]; nextCursor: string | null }>(
      `/api/links${qs ? `?${qs}` : ""}`,
    );
  },
  // Mutation responses are bare database rows (no enriched joins).
  createLink: (payload: Record<string, unknown>) =>
    request<LinkMutationResult>("/api/links", { method: "POST", body: JSON.stringify(payload) }),
  updateLink: (id: number, payload: Record<string, unknown>) =>
    request<LinkMutationResult>(`/api/links/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),

  mySources: () => request<{ sources: MySource[] }>("/api/me/sources"),
  submitSource: (payload: { url: string; title: string; note?: string }) =>
    request<MySource>("/api/me/sources", { method: "POST", body: JSON.stringify(payload) }),
  audit: (before?: number) =>
    request<{ entries: AuditEntry[]; nextCursor: number | null }>(
      `/api/audit${before ? `?before=${before}` : ""}`,
    ),
};
