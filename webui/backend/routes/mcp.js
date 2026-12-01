import { readMcpConfig, regenerateMcpToken, removeMcpEndpoint, setMcpEnabled, writeMcpEndpoint } from '../mcp-config.js';
import { SUPPORTED_PROTOCOL_VERSIONS } from '../mcp-runtime.js';
import { requireThisComputer } from './helpers.js';

// These routes expose and rotate the MCP credential, so they are for this computer only even when LAN access
// is on. The running server supplies the random port and the Electron shell supplies its exact stdio command.
export function registerMcpRoutes(app, { listening, instanceId }) {
  function state() {
    const config = readMcpConfig();
    const current = listening();
    return {
      enabled: config.enabled,
      url: current ? `http://127.0.0.1:${current.port}/mcp` : '',
      token: config.token || '',
      stdioCommand: process.env.MONOS_MCP_STDIO_COMMAND || 'Monos --mcp-stdio',
    };
  }

  function refreshEndpoint() {
    const current = listening();
    if (current && readMcpConfig().enabled) {
      writeMcpEndpoint({ port: current.port, instanceId, protocolVersions: SUPPORTED_PROTOCOL_VERSIONS });
    } else {
      // The person explicitly disabled MCP on this running server. A discovery file left by an older,
      // crashed instance is stale too, so the control action clears it regardless of its instance id.
      removeMcpEndpoint();
    }
  }

  app.get('/api/mcp', requireThisComputer, (req, res) => {
    res.json(state());
  });

  app.put('/api/mcp', requireThisComputer, (req, res) => {
    if (typeof req.body?.enabled !== 'boolean') {
      res.status(400).json({ detail: 'enabled must be true or false', code: 'invalid_enabled' });
      return;
    }
    setMcpEnabled(req.body.enabled);
    refreshEndpoint();
    res.json(state());
  });

  app.post('/api/mcp/token', requireThisComputer, (req, res) => {
    regenerateMcpToken();
    refreshEndpoint();
    res.json(state());
  });
}
