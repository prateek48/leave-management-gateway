const { ApolloServer } = require("@apollo/server");
const { startStandaloneServer } = require("@apollo/server/standalone");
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
const PUBLIC_FIELDS = new Set(["signup", "login", "__schema", "__type"]);

class AuthenticatedDataSource extends RemoteGraphQLDataSource {
  willSendRequest({ request, context }) {
    if (context.userId) {
      request.http.headers.set("x-user-id", context.userId);
    }
  }
}

function unauthenticated() {
  return new GraphQLError("Not authenticated", {
    extensions: { code: "UNAUTHENTICATED" },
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

const server = new ApolloServer({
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

startStandaloneServer(server, {
  listen: { port: PORT },
  context: async ({ req }) => ({ userId: readUserId(req) }),
}).then(({ url }) => {
  console.log(`Gateway ready at ${url}`);
});
