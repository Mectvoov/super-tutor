import { createHash } from 'crypto';

export const revisionOf = (data: string): string => createHash('sha256').update(data).digest('hex');
export class EcosystemConflict extends Error {}
