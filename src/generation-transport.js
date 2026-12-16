import { Agent } from 'undici';

// Node's default HTTP client closes requests after five minutes without headers
// or body bytes. Long reasoning turns can legitimately be silent for longer.
// Scope this to generation. The connect deadline and caller's abort signal remain.
export const generationDispatcher = new Agent({ headersTimeout: 0, bodyTimeout: 0 });

// Transport errors can contain private URLs or response content. Keep only a
// known category and discard the original exception.
export function interruptionCode(error, fallback='connection_interrupted') {
  const code = error?.cause?.code ?? error?.code;
  switch (code) {
    case 'UND_ERR_HEADERS_TIMEOUT': return 'headers_timeout';
    case 'UND_ERR_BODY_TIMEOUT': return 'body_timeout';
    case 'UND_ERR_CONNECT_TIMEOUT': return 'connect_timeout';
    case 'UND_ERR_SOCKET':
    case 'ECONNRESET': return 'connection_closed';
    case 'ENOTFOUND':
    case 'EAI_AGAIN': return 'dns_failure';
    default: return error?.name==='TimeoutError' ? 'request_timeout' : fallback;
  }
}
