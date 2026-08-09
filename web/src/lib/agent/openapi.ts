export const AGENT_OPENAPI = {
  openapi: "3.0.3",
  info: {
    title: "Exebox Agent API",
    version: "1.0.0",
    description:
      "Token-authenticated sandbox lifecycle API for coding agents. Auth: Authorization: Bearer <api-key>.",
  },
  servers: [{ url: "/api/v1" }],
  components: {
    securitySchemes: {
      bearerAuth: {
        type: "http",
        scheme: "bearer",
      },
    },
    schemas: {
      Sandbox: {
        type: "object",
        properties: {
          name: { type: "string" },
          instance_id: { type: "string" },
          worker: { type: "string" },
          type: { type: "string" },
          status: { type: "string" },
          ipv4: { type: "string" },
          architecture: { type: "string" },
          https: {
            type: "string",
            description:
              "Public guest URL (https://<name>.<base>) when Pangolin route is configured",
          },
        },
        required: ["name", "instance_id", "worker", "type", "status"],
      },
      ExecResult: {
        type: "object",
        properties: {
          exit_code: { type: "integer" },
          stdout: { type: "string" },
          stderr: { type: "string" },
        },
        required: ["exit_code", "stdout", "stderr"],
      },
      Error: {
        type: "object",
        properties: { error: { type: "string" } },
        required: ["error"],
      },
    },
  },
  security: [{ bearerAuth: [] }],
  paths: {
    "/sandboxes": {
      get: {
        summary: "List sandboxes",
        responses: {
          "200": {
            description: "OK",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    sandboxes: {
                      type: "array",
                      items: { $ref: "#/components/schemas/Sandbox" },
                    },
                  },
                },
              },
            },
          },
        },
      },
      post: {
        summary: "Create sandbox (warm claim or cold create)",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["name"],
                properties: {
                  name: { type: "string" },
                  worker: { type: "string" },
                  image: { type: "string" },
                  from: { type: "string", description: "Local base alias" },
                  type: {
                    type: "string",
                    enum: ["container", "virtual-machine", "vm"],
                  },
                  memory: {
                    description:
                      "RAM in GiB: 1 (default), 2, or 4. Also accepts 1GiB/2GiB/4GiB. Sizes above 1GiB skip warm-pool claim.",
                    oneOf: [
                      { type: "integer", enum: [1, 2, 4] },
                      {
                        type: "string",
                        enum: ["1", "2", "4", "1GiB", "2GiB", "4GiB"],
                      },
                    ],
                  },
                },
              },
            },
          },
        },
        responses: {
          "201": {
            description: "Created",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    sandbox: { $ref: "#/components/schemas/Sandbox" },
                  },
                },
              },
            },
          },
        },
      },
    },
    "/sandboxes/{name}": {
      get: {
        summary: "Get sandbox",
        parameters: [
          { name: "name", in: "path", required: true, schema: { type: "string" } },
        ],
        responses: {
          "200": {
            description: "OK",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    sandbox: { $ref: "#/components/schemas/Sandbox" },
                  },
                },
              },
            },
          },
        },
      },
      delete: {
        summary: "Delete sandbox",
        parameters: [
          { name: "name", in: "path", required: true, schema: { type: "string" } },
        ],
        responses: {
          "200": { description: "Deleted" },
          "404": { description: "Not found" },
        },
      },
    },
    "/sandboxes/{name}/exec": {
      post: {
        summary: "Run command in a named sandbox",
        parameters: [
          { name: "name", in: "path", required: true, schema: { type: "string" } },
        ],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["command"],
                properties: {
                  command: {
                    type: "array",
                    items: { type: "string" },
                    minItems: 1,
                  },
                  timeout_sec: { type: "integer", minimum: 1, maximum: 600 },
                },
              },
            },
          },
        },
        responses: {
          "200": {
            description: "OK",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/ExecResult" },
              },
            },
          },
        },
      },
    },
    "/exec": {
      post: {
        summary: "Ephemeral exec (claim/create → run → delete)",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["command"],
                properties: {
                  command: {
                    type: "array",
                    items: { type: "string" },
                    minItems: 1,
                  },
                  timeout_sec: { type: "integer" },
                  worker: { type: "string" },
                  image: { type: "string" },
                  from: { type: "string" },
                  type: { type: "string" },
                  memory: {
                    description:
                      "RAM in GiB for ephemeral create: 1 (default), 2, or 4.",
                    oneOf: [
                      { type: "integer", enum: [1, 2, 4] },
                      {
                        type: "string",
                        enum: ["1", "2", "4", "1GiB", "2GiB", "4GiB"],
                      },
                    ],
                  },
                },
              },
            },
          },
        },
        responses: {
          "200": {
            description: "OK",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/ExecResult" },
              },
            },
          },
        },
      },
    },
    "/openapi.json": {
      get: {
        summary: "OpenAPI document",
        security: [],
        responses: {
          "200": { description: "OpenAPI JSON" },
        },
      },
    },
  },
} as const;
