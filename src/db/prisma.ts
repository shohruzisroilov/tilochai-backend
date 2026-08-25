import { PrismaClient } from '@prisma/client';
import argon2 from 'argon2';

export const prisma = new PrismaClient();

// Add BigInt JSON serialization helper so Fastify JSON responses work seamlessly
(BigInt.prototype as any).toJSON = function () {
  return Number(this);
};

/**
 * Password hashing helper using argon2 (standard argon2id algorithm)
 */
export async function hashPassword(password: string): Promise<string> {
  return argon2.hash(password);
}

/**
 * Password verification helper using argon2
 */
export async function verifyPassword(hash: string, plain: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, plain);
  } catch {
    return false;
  }
}
