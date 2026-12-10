import "fastify";

declare module "fastify" {
  interface FastifyRequest {
    user?: {
      id: string;
      email: string;
      login: string;
      role: string;
      sessionId: string;
    };
  }
}
