#!/usr/bin/env node
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { createServer } from './server.ts';
import { serveHttp } from './http.ts';

// Padrão: stdio. Modo HTTP (MCP remoto) só com `guard-mcp serve-http` ou GUARD_MCP_TRANSPORT=http.
if (process.argv[2] === 'serve-http' || process.env['GUARD_MCP_TRANSPORT'] === 'http') {
  await serveHttp();
} else {
  await serveStdio(() => createServer());
}
