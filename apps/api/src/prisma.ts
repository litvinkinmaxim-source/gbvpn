/**
 * Lazily-constructed Prisma client: constructing it eagerly would throw in
 * environments without a valid DATABASE_URL (previews, health checks), and the
 * whole API would never boot. Any real query surfaces that as an error.
 */

import { PrismaClient } from '@prisma/client';

let instance: PrismaClient | undefined;

function getInstance(): PrismaClient {
  if (!instance) instance = new PrismaClient();
  return instance;
}

export const prisma: PrismaClient = new Proxy({} as PrismaClient, {
  get(_target, prop) {
    const client = getInstance() as unknown as Record<string | symbol, unknown>;
    return client[prop];
  },
  has(_target, prop) {
    return prop in (getInstance() as unknown as object);
  },
});