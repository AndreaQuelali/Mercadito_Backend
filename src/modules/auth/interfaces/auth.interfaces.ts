export interface IAuthResponse<T = unknown> {
  ok: boolean;
  status?: number;
  /** Seconds to wait, for a 429 */
  retryAfter?: number;
  message: string;
  data?: T;
}

export interface IAuthTokenPayload {
  userId: number;
  email: string;
  role: string;
}
