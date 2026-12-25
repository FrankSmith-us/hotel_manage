import path from 'node:path';

// TypeScript emits src/config under dist while runtime data stays in server.
const base = path.resolve(__dirname, '../..');
export const serverRoot = path.basename(base) === 'dist' ? path.dirname(base) : base;
