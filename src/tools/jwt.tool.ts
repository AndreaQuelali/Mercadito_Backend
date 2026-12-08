import jwt from 'jsonwebtoken'

import { ENV } from '../config/env.config'
import { UserRole } from '@prisma/client'

export interface IAuthPayload {
  name: string;
  email: string;
  sub: string; // userId
  role: UserRole;
  sellerId: string | null;
  /** false when the user has not accepted the current terms (SPEC 21). Absent in older tokens */
  terms?: boolean;
}

export function generateAccessToken (payload: IAuthPayload) {
  const token = jwt.sign(
    payload,
    ENV.JWT_SECRET,
    {
      expiresIn: ENV.ACCESS_TOKEN_TTL as jwt.SignOptions['expiresIn'],
      algorithm: 'HS256'
    }
  )

  return token;
}
