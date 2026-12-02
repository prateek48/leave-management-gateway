const express = require("express");
const cors = require("cors");
const { ApolloServer } = require("@apollo/server");
const { expressMiddleware } = require("@apollo/server/express4");
const {
  ApolloGateway,
  IntrospectAndCompose,
  RemoteGraphQLDataSource,
} = require("@apollo/gateway");
const { GraphQLError, Kind } = require("graphql");
const jwt = require("jsonwebtoken");

const PORT = Number(process.env.PORT || 4000);
const USER_SERVICE_URL = process.env.USER_SERVICE_URL || "http://localhost:8080/graphql";
const LEAVE_SERVICE_URL = process.env.LEAVE_SERVICE_URL || "http://localhost:8081/graphql";
const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) {
  console.error("JWT_SECRET is not set. Set it to the same value user-service uses.");
  process.exit(1);
}
// Web pages allowed to call this API from another address, comma-separated.
// Empty means same-origin only (local dev goes through the Vite proxy).
const CORS_ORIGINS = (process.env.CORS_ORIGINS || "")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);
const PUBLIC_FIELDS = new Set(["signup", "login", "__schema", "__type"]);

// On Google Cloud Run the subgraphs only accept callers that present a Google ID token.
// The gateway gets one for each subgraph from the metadata server. Off by default (local dev, Docker).
const GOOGLE_ID_TOKENS = process.env.GOOGLE_ID_TOKENS === "true";
const idTokenCache = new Map();

async function googleIdToken(audience) {
  const cached = idTokenCache.get(audience);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.token;
  }
  const url =
    "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity?audience=" +
    encodeURIComponent(audience);
  const response = await fetch(url, { headers: { "Metadata-Flavor": "Google" } });
  if (!response.ok) {
    throw new Error(`Metadata server returned ${response.status} for an ID token`);
  }
  const token = await response.text();
  // Tokens last an hour; refresh a little early
  idTokenCache.set(audience, { token, expiresAt: Date.now() + 50 * 60 * 1000 });
  return token;
}

class AuthenticatedDataSource extends RemoteGraphQLDataSource {
  async willSendRequest({ request, context }) {
    if (context?.userId) {
      request.http.headers.set("x-user-id", context.userId);
    }
    if (GOOGLE_ID_TOKENS) {
      const token = await googleIdToken(new URL(this.url).origin);
      request.http.headers.set("authorization", `Bearer ${token}`);
    }
  }
}

// 401, not 500, so the browser (and CloudFront) can tell "log in again" apart from "server broke"
function unauthenticated() {
  return new GraphQLError("Not authenticated", {
    extensions: { code: "UNAUTHENTICATED", http: { status: 401 } },
  });
}

function rootFieldNames(document) {
  const names = new Set();
  for (const definition of document.definitions) {
    if (definition.kind !== Kind.OPERATION_DEFINITION) {
      continue;
    }
    for (const selection of definition.selectionSet.selections) {
      if (selection.kind === Kind.FIELD) {
        names.add(selection.name.value);
      }
    }
  }
  return names;
}

function readUserId(req) {
  const header = req.headers.authorization || "";
  if (!header) {
    return null;
  }
  if (!header.startsWith("Bearer ")) {
    throw unauthenticated();
  }
  const token = header.slice("Bearer ".length).trim();
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    if (!payload.sub) {
      throw unauthenticated();
    }
    return String(payload.sub);
  } catch (error) {
    if (error instanceof GraphQLError) {
      throw error;
    }
    throw unauthenticated();
  }
}

function buildServer() {
  const gateway = new ApolloGateway({
    supergraphSdl: new IntrospectAndCompose({
      subgraphs: [
        { name: "user-service", url: USER_SERVICE_URL },
        { name: "leave-service", url: LEAVE_SERVICE_URL },
      ],
    }),
    buildService({ url }) {
      return new AuthenticatedDataSource({ url });
    },
  });

  return new ApolloServer({
    gateway,
    includeStacktraceInErrorResponses: false,
    plugins: [
      {
        async requestDidStart() {
          return {
            async didResolveOperation(requestContext) {
              const fields = rootFieldNames(requestContext.document);
              const requiresAuth = [...fields].some((name) => !PUBLIC_FIELDS.has(name));
              if (requiresAuth && !requestContext.contextValue.userId) {
                throw unauthenticated();
              }
            },
          };
        },
      },
    ],
  });
}

// The subgraphs can take ~30s to boot. Keep trying instead of crashing on the first attempt.
async function startWithRetry(attempts = 30, delayMs = 5000) {
  for (let attempt = 1; ; attempt++) {
    const server = buildServer();
    try {
      await server.start();
      return server;
    } catch (error) {
      if (attempt >= attempts) {
        throw error;
      }
      console.warn(`Subgraphs not ready (attempt ${attempt}/${attempts}): ${error.message}`);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

async function main() {
  const server = await startWithRetry();
  const app = express();

  // The load balancer calls this to decide whether the gateway is healthy
  app.get("/health", (_req, res) => res.send("ok"));

  app.use(
    "/graphql",
    cors({ origin: CORS_ORIGINS }),
    express.json(),
    expressMiddleware(server, {
      context: async ({ req }) => ({ userId: readUserId(req) }),
    }),
  );

  app.listen(PORT, () => {
    console.log(`Gateway ready at http://localhost:${PORT}/graphql`);
  });
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
