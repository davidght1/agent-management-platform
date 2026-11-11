export interface OfficeEnv {
  DB: D1Database;
  OFFICE_ENCRYPTION_KEY?: string;
  /** Enabled by the local desktop host, never by client request input. */
  DESKTOP_MODE?: boolean;
}
export interface OfficeVariables {
  user: { id: string; name: string; email: string };
}
export type OfficeHonoEnv = { Bindings: OfficeEnv; Variables: OfficeVariables };

export class ApiFault extends Error {
  constructor(public readonly status: 400 | 401 | 403 | 404 | 409 | 413 | 429 | 500 | 503, public readonly code: string, message: string) {
    super(message);
  }
}
