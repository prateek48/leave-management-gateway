# Leave Management — gateway

Apollo Federation gateway (Node) and the only API the browser talks to. It composes the user-service and leave-service subgraphs into one GraphQL schema. It checks the JWT on every request except `signup` and `login`, and forwards the user's id to the subgraphs in the `x-user-id` header.

| What | Where |
| --- | --- |
| GraphQL endpoint | `http://localhost:4000/graphql` |

## Prerequisites

- Node.js 20 or newer
- [user-service](https://github.com/prateek48/leave-management-user-service) and [leave-service](https://github.com/prateek48/leave-management-leave-service) **already running**. The gateway reads their schemas once at startup (`IntrospectAndCompose`). If either is down, it fails to start; if you change a subgraph's schema, restart the gateway.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `JWT_SECRET` | demo key in `index.js` | Key for verifying JWTs. **Must be identical to user-service's `JWT_SECRET`.** Always set it outside local development. |
| `PORT` | `4000` | Port the gateway listens on |
| `USER_SERVICE_URL` | `http://localhost:8080/graphql` | user-service subgraph |
| `LEAVE_SERVICE_URL` | `http://localhost:8081/graphql` | leave-service subgraph |

## Run

```bash
npm install
export JWT_SECRET='the-same-secret-as-user-service'
npm start
```

You should see `Gateway ready at http://localhost:4000/`.

## Try it

```bash
curl -s http://localhost:4000/graphql \
  -H 'content-type: application/json' \
  -d '{"query":"mutation { login(email:\"you@example.com\", password:\"your-password\") { token } }"}'
```

Send the returned token as `Authorization: Bearer <token>` to call `me`, `myLeaves` or `applyLeave`.

## Running the whole system

Start the pieces in this order:

| Order | Repo | Command | Port |
| --- | --- | --- | --- |
| 1 | [user-schema](https://github.com/prateek48/leave-management-user-schema) | `./gradlew publishToMavenLocal` | — |
| 2 | [user-service](https://github.com/prateek48/leave-management-user-service) | `./gradlew bootRun` | 8080, 9091 |
| 3 | [leave-service](https://github.com/prateek48/leave-management-leave-service) | `./gradlew bootRun` | 8081 |
| 4 | **gateway** (this repo) | `npm start` | 4000 |
| 5 | [web](https://github.com/prateek48/leave-management-web) | `npm run dev` | 5173 |

Then open http://localhost:5173/signup.
