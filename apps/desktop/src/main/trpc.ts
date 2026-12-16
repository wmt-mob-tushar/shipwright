/** The one tRPC instance: every router (./api, ./crewapi) is built from it so they merge into one AppRouter. */
import { initTRPC } from '@trpc/server';
import superjson from 'superjson';

export const t = initTRPC.create({ transformer: superjson, isServer: true });
