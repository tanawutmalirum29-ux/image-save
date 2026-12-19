import { WorkerEntrypoint } from 'cloudflare:workers';
import { studioRequest } from './index.js';

export { default, VaultAuth, VaultQuota } from './index.js';

// Only available via an explicitly configured, same-account service binding.
// The public fetch handler never treats a hostname or client header as a credential.
export class StudioVault extends WorkerEntrypoint {
  fetch(request) { return studioRequest(request, this.env); }
}
