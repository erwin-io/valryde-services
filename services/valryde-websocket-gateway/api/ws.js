import {createRuntime} from '../runtime.mjs';
// Vercel native WebSocket server entrypoint; the exact same runtime powers
// local Node. Require TLS for all externally hosted dependencies.
const runtime=createRuntime(process.env);
export default runtime.server;
