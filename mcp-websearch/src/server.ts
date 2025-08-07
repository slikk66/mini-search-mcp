import express from "express";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";

// Build an MCP server with our web_search tool (Zod schema)
function createServer() {
    const server = new McpServer({
        name: "websearch-mcp",
        version: "1.0.0",
    });

    const inputSchema = {
        q: z.string().min(1, "query required"),
        max: z.number().int().min(1).max(20).optional(),
        categories: z.string().optional(),
        language: z.string().optional(),
        time_range: z.string().optional(),
    } satisfies z.ZodRawShape;

    server.registerTool(
        "web_search",
        {
            title: "Web Search via SearxNG",
            description:
                "Free meta-search (no API key). Returns title, url, snippet.",
            inputSchema,
        },
        async ({
            q,
            max = 5,
            categories = "general",
            language = "en",
            time_range,
        }) => {
            const base = process.env.SEARXNG_URL ?? "http://localhost:8080";
            const url = new URL("/search", base);
            url.searchParams.set("q", q);
            url.searchParams.set("format", "json");
            url.searchParams.set("categories", categories);
            url.searchParams.set("language", language);
            if (time_range) url.searchParams.set("time_range", time_range);

            const res = await fetch(url, {
                headers: { accept: "application/json" },
            });
            if (!res.ok) {
                const text = await res.text();
                return {
                    content: [
                        {
                            type: "text",
                            text: `SearxNG error ${res.status}: ${text}`,
                        },
                    ],
                };
            }

            const data: any = await res.json();
            const results = Array.isArray(data?.results)
                ? data.results.slice(0, max).map((r: any) => ({
                      title: r.title,
                      url: r.url,
                      snippet: r.content,
                  }))
                : [];

            return {
                content: [
                    {
                        type: "text",
                        text: JSON.stringify(
                            { query: q, count: results.length, results },
                            null,
                            2
                        ),
                    },
                ],
            };
        }
    );

    return server;
}

// HTTP server with session-managed Streamable HTTP transport
const app = express();
app.use(express.json());

const transports: Record<string, StreamableHTTPServerTransport> = {};

app.post("/mcp", async (req, res) => {
    const existingId = req.headers["mcp-session-id"] as string | undefined;

    let transport: StreamableHTTPServerTransport | undefined;

    if (existingId && transports[existingId]) {
        transport = transports[existingId];
    } else if (!existingId && isInitializeRequest(req.body)) {
        transport = new StreamableHTTPServerTransport({
            sessionIdGenerator: () => randomUUID(),
            // For local-only use you can enable this:
            // enableDnsRebindingProtection: true,
            // allowedHosts: ["127.0.0.1", "localhost"]
            onsessioninitialized: (sessionId) => {
                transports[sessionId] =
                    transport as StreamableHTTPServerTransport;
            },
        });

        transport.onclose = () => {
            const sid = transport?.sessionId;
            if (sid) delete transports[sid];
        };

        const server = createServer();
        await server.connect(transport);
    } else {
        res.status(400).json({
            jsonrpc: "2.0",
            error: {
                code: -32000,
                message: "Bad Request: No valid session ID provided",
            },
            id: null,
        });
        return;
    }

    await transport.handleRequest(req, res, req.body);
});

// GET for notifications (SSE) and DELETE for termination
const handleSessionReq = async (
    req: express.Request,
    res: express.Response
) => {
    const sessionId = req.headers["mcp-session-id"] as string | undefined;
    if (!sessionId || !transports[sessionId]) {
        res.status(400).send("Invalid or missing session ID");
        return;
    }
    await transports[sessionId].handleRequest(req, res);
};

app.get("/mcp", handleSessionReq);
app.delete("/mcp", handleSessionReq);

const PORT = Number(process.env.PORT || 3333);
app.listen(PORT, () => {
    console.log(`MCP server listening on http://localhost:${PORT}/mcp`);
});
