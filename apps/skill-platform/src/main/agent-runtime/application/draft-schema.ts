const text = { type: 'string', minLength: 1, maxLength: 500 };
export const draftSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['kind', 'name', 'reason'],
  properties: {
    kind: { type: 'string', enum: ['skill', 'tool'] },
    name: text,
    reason: text,
    resourceId: text,
    userRequest: { type: 'string', minLength: 2, maxLength: 500 },
    edits: {
      type: 'array',
      minItems: 1,
      maxItems: 100,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['path', 'content'],
        properties: { path: text, content: { type: ['string', 'null'] } },
      },
    },
    plugin: {
      type: 'object',
      required: ['identifier', 'description', 'inputSchema', 'outputSchema', 'tests'],
      properties: {
        identifier: text,
        description: text,
        inputSchema: { type: 'object' },
        outputSchema: { type: 'object' },
        tests: { type: 'array' },
      },
    },
    code: { type: 'string', minLength: 1 },
  },
};
