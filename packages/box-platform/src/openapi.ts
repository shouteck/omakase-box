// /openapi.json: the three calls of calls.ts as an OpenAPI 3.1 description, for the origin that was asked.
import { type Call, CALLS, FIND_BOUNTIES, GET_BOUNTY, PRODUCT, type Schema } from './calls.js';
import { PROBLEM_TYPE } from './problems.js';

// RFC 9457 problem details (problems.ts): programs go by `type`, people read `detail`.
const PROBLEM: Record<string, Schema> = { type: { type: 'string' }, title: { type: 'string' }, status: { type: 'integer' }, detail: { type: 'string' } };
const ERROR: Schema = { type: 'object', properties: PROBLEM, required: Object.keys(PROBLEM) };
const NOT_FOUND: Schema = { type: 'object', properties: { ...PROBLEM, not_listed: { type: 'object', properties: { reason: { type: 'string' }, issues: { type: 'array', items: { type: 'string' } } }, required: ['reason', 'issues'] } }, required: Object.keys(PROBLEM) };

const content = (type: string, schema: Schema, description: string) => ({ description, content: { [type]: { schema } } });
const refusals: Readonly<Record<string, object>> = {
  [FIND_BOUNTIES.name]: { 400: content(PROBLEM_TYPE, ERROR, 'What is wrong with the request, and the next step.') },
  [GET_BOUNTY.name]: { 404: content(PROBLEM_TYPE, NOT_FOUND, 'Not on Omakase Box, and the next step.') }
};

const operation = (call: Call) => ({
  operationId: call.name,
  summary: call.title,
  description: call.description,
  parameters: Object.entries(call.inputs).map(([name, { description, ...schema }]) => ({
    name, in: call.path.includes(`{${name}}`) ? 'path' : 'query', required: call.required.includes(name), ...(description === undefined ? {} : { description }), schema
  })),
  responses: {
    200: call.output === null ? content('text/plain', { type: 'string' }, 'The steps, as Markdown.') : content('application/json', call.output, 'The answer.'),
    ...refusals[call.name]
  }
});

export const openapiDocument = (origin: string) => ({
  openapi: '3.1.0',
  info: { title: PRODUCT.name, version: PRODUCT.version, description: PRODUCT.short },
  servers: [{ url: origin }],
  paths: Object.fromEntries(CALLS.map(call => [call.path, { get: operation(call) }]))
});

export function openapiResponse(request: Request): Response {
  return new Response(JSON.stringify(openapiDocument(new URL(request.url).origin)), { headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=3600' } });
}
