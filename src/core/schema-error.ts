import type { z } from 'zod';

/** Validates `value`, or throws one readable line per problem instead of Zod's JSON dump. */
export function parseWithSchema<T extends z.ZodType>(schema: T, value: unknown, file: string): z.output<T> {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const problems = result.error.issues.map((issue) => {
    const where = issue.path.map(String).join('.');
    return `  - ${where ? `${where}: ` : ''}${issue.message}`;
  });
  throw new Error(`Invalid schema in ${file}:\n${problems.join('\n')}`);
}
