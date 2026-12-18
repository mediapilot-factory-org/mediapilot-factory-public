import type { FastifyReply } from "fastify";

import { ApiAccessError } from "./api-access.js";

export function sendApiAccessError(
  reply: FastifyReply,
  error: ApiAccessError,
): FastifyReply {
  return reply
    .status(
      error.code === "API_AUTHENTICATION_REQUIRED"
        ? 401
        : error.code === "API_AUTHORIZATION_DENIED"
          ? 403
          : 422,
    )
    .send({
      error: {
        code: error.code,
        message: error.message,
      },
    });
}
