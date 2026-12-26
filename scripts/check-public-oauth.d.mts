export function checkPublicOAuth(
  publicUrl: string,
  options?: {
    fetchImpl?: (url: string | URL | Request, init?: RequestInit) => Promise<Response>
    lookup?: (host: string) => Promise<string[]>
  },
): Promise<string[]>
