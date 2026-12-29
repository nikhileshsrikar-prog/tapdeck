'use strict';
// MCP server: lets Claude, Codex and other agents use the phone as a set of tools.
const { Server } = require('@modelcontextprotocol/sdk/server/index.js');
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');
const { ListToolsRequestSchema, CallToolRequestSchema } = require('@modelcontextprotocol/sdk/types.js');
const { TOOLS, INSTRUCTIONS } = require('./tools');
const { send } = require('./client');

const PREFIX = 'phone_';
const server = new Server({ name: 'tapdeck', version: TAPDECK_VERSION }, { capabilities: { tools: {} }, instructions: INSTRUCTIONS });

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: TOOLS.map((t) => ({
    name: PREFIX + t.name,
    description: t.description,
    inputSchema: { type: 'object', properties: t.properties, ...(t.required ? { required: t.required } : {}), additionalProperties: false },
    annotations: { title: `Phone: ${t.name.replace('_', ' ')}`, readOnlyHint: !!t.readOnly, openWorldHint: true },
  })),
}));

server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
  const tool = TOOLS.find((t) => PREFIX + t.name === params.name);
  if (!tool) return { isError: true, content: [{ type: 'text', text: `There is no tool called ${params.name}.` }] };
  try {
    const result = await send(tool.name, params.arguments || {});
    const content = [{ type: 'text', text: result.text }];
    for (const image of result.images || []) {
      if (image.label) content.push({ type: 'text', text: image.label });
      content.push({ type: 'image', data: image.data, mimeType: image.mimeType });
    }
    return { content };
  } catch (e) {
    return { isError: true, content: [{ type: 'text', text: e.message }] };
  }
});

server.connect(new StdioServerTransport()).catch((e) => {
  console.error(e);
  process.exit(1);
});
