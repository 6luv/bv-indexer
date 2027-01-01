import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  Logger,
} from "@nestjs/common";
import type { Response } from "express";
import { JobAlreadyRunningError } from "@/sync/domain/model/sync-job";
import { isVisitorMode } from "../visitor";
import {
  getErrorChain,
  isRejectedApiKey,
  redactSecrets,
  toPublicErrorMessage,
} from "./public-error";

type ErrorReply = {
  status: number;
  body: { ok: false; code: string; message: string; field?: string };
};

const reply = (status: number, code: string, message: string): ErrorReply => ({
  status,
  body: { ok: false, code, message },
});

function fromHttpStatus(status: number, message: string): ErrorReply {
  const code =
    status === 400 ? "BAD_REQUEST" : status === 404 ? "NOT_FOUND" : "HTTP_ERROR";
  // JSON 해석 오류의 문구에는 요청 본문 일부가 들어 있다.
  const isJsonError = status === 400 && /\bJSON\b/.test(message);

  return reply(
    status,
    code,
    isJsonError ? "Request body is not valid JSON" : redactSecrets(message),
  );
}

function fromHttpException(exception: HttpException): ErrorReply {
  const status = exception.getStatus();
  const response = exception.getResponse();
  const body = (typeof response === "object" ? response : {}) as Record<
    string,
    unknown
  >;

  if (typeof body.code === "string") {
    return { status, body: { ...body, ok: false } as ErrorReply["body"] };
  }
  return fromHttpStatus(
    status,
    Array.isArray(body.message) ? body.message.join(", ") : exception.message,
  );
}

// 본문이 너무 큰 요청처럼 Express가 직접 던지는 4xx 오류
function isClientHttpError(
  error: unknown,
): error is Error & { statusCode: number } {
  if (!(error instanceof Error)) return false;
  const { expose, statusCode } = error as {
    expose?: unknown;
    statusCode?: unknown;
  };
  return (
    expose === true &&
    typeof statusCode === "number" &&
    statusCode >= 400 &&
    statusCode < 500
  );
}

function toErrorReply(error: unknown): ErrorReply {
  if (error instanceof HttpException) return fromHttpException(error);
  if (error instanceof JobAlreadyRunningError) {
    return reply(409, "JOB_ALREADY_RUNNING", "Job is already running");
  }
  if (isClientHttpError(error)) {
    return fromHttpStatus(error.statusCode, error.message);
  }

  if (isVisitorMode() && isRejectedApiKey(error)) {
    const { status, body } = reply(
      400,
      "INVALID_API_KEY",
      "Infura rejected the API key",
    );
    return { status, body: { ...body, field: "apiKey" } };
  }

  const message = toPublicErrorMessage(error);
  switch (message) {
    case "RPC request failed":
      return reply(503, "RPC_UNAVAILABLE", message);
    case "Database request failed":
      return reply(503, "DATABASE_UNAVAILABLE", message);
    default:
      return reply(500, "INTERNAL_ERROR", message);
  }
}

function toLogText(error: unknown): string {
  try {
    const texts = getErrorChain(error).map((item) =>
      String((item as Error | null | undefined)?.stack ?? item),
    );
    return redactSecrets(texts.join("\nCaused by: "));
  } catch {
    return "Unreadable error";
  }
}

@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(ApiExceptionFilter.name);

  catch(error: unknown, host: ArgumentsHost): void {
    const { status, body } = toErrorReply(error);
    if (status >= 500 && !(error instanceof HttpException)) {
      this.logger.error(toLogText(error));
    }

    const response = host.switchToHttp().getResponse<Response>();
    if (response.headersSent) return;
    response.status(status).json(body);
  }
}
