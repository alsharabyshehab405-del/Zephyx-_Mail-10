/**
 * Zod v4-compatible zodResolver.
 *
 * The `@hookform/resolvers/zod` v3.10.0 resolver checks `error.errors`
 * (Zod v3 format), but Zod v4 renamed it to `error.issues` and `error.errors`
 * is now `undefined`. When validation fails the original resolver throws the
 * raw ZodError instead of mapping it to form errors, which surfaces as a
 * runtime error. This wrapper uses `error.issues` so form validation works
 * correctly under Zod v4.
 */
import { toNestErrors, validateFieldsNatively } from "@hookform/resolvers";
import { appendErrors, type FieldValues, type Resolver } from "react-hook-form";
import type { z } from "zod";

type ZodIssueLike = {
  code: string;
  message: string;
  path: (string | number)[];
  unionErrors?: { errors: ZodIssueLike[] }[];
};

function mapIssues(
  issues: ZodIssueLike[],
  all: boolean,
): Record<string, { message: string; type: string; types?: Record<string, string | string[]> }> {
  const result: Record<string, { message: string; type: string; types?: Record<string, string | string[]> }> = {};
  const queue = [...issues];

  while (queue.length) {
    const issue = queue[0];
    const key = issue.path.join(".");

    if (!result[key]) {
      if ("unionErrors" in issue && issue.unionErrors?.length) {
        const first = issue.unionErrors[0].errors[0];
        result[key] = { message: first.message, type: first.code };
      } else {
        result[key] = { message: issue.message, type: issue.code };
      }
    }

    if ("unionErrors" in issue && issue.unionErrors) {
      for (const ue of issue.unionErrors) {
        for (const e of ue.errors) queue.push(e);
      }
    }

    if (all) {
      const existing = result[key].types;
      const prev = existing?.[issue.code];
      result[key] = appendErrors(
        key,
        all,
        result,
        issue.code,
        prev ? ([] as string[]).concat(prev as string[], issue.message) : issue.message,
      ) as typeof result[string];
    }

    queue.shift();
  }

  return result;
}

export function zodResolver<TValues extends FieldValues>(
  schema: z.ZodType<TValues>,
  schemaOptions?: Parameters<z.ZodType<TValues>["parse"]>[1],
  resolverOptions: { mode?: "sync" | "async"; raw?: boolean } = {},
): Resolver<TValues> {
  return async (values, _context, options) => {
    try {
      const parsed =
        resolverOptions.mode === "sync"
          ? schema.parse(values, schemaOptions)
          : await schema.parseAsync(values, schemaOptions);

      if (options.shouldUseNativeValidation) validateFieldsNatively({}, options);

      return { errors: {}, values: resolverOptions.raw ? values : parsed };
    } catch (error: unknown) {
      // Zod v4 uses `issues`; Zod v3 used `errors`. Check both for safety.
      const validationError = error as { issues?: unknown; errors?: unknown } | null | undefined;
      const issues = validationError?.issues ?? validationError?.errors;
      if (Array.isArray(issues)) {
        return {
          values: {},
          errors: toNestErrors(
            mapIssues(issues, !options.shouldUseNativeValidation && options.criteriaMode === "all"),
            options,
          ),
        };
      }
      throw error;
    }
  };
}
