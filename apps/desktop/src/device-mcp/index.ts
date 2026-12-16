/**
 * Shipwright's device MCP server (stdio), launched per agent session for device QA, test-case and audit roles.
 * Built by electron-vite into out/main/device-mcp.js and run with Electron as Node (ELECTRON_RUN_AS_NODE=1), so
 * it needs neither MobPilot nor a separate Node install. See packages/device.
 */
import { startDeviceMcp } from '@shipwright/device/mcp';

startDeviceMcp();
