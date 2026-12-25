import { describe, expect, it } from 'vitest';
import {
	blankSourceForm,
	canSave,
	canTest,
	connectionForItem,
	connectionPayload,
	formFromItem,
	missingFields,
	schemaDefaults,
	sourcePayload,
	togglePayload
} from './externalKnowledge';

const conn = { id: 'c1', name: 'Q', provider: 'qdrant', endpoint: 'https://q', config: { timeout: 10 }, enabled: true };
const ready = { ...blankSourceForm(), name: 'KB', endpoint: 'https://q', sourceName: 'docs', testQuery: 'hi' };

describe('schemaDefaults', () => {
	it('knows where each provider keeps its fields', () => {
		expect(schemaDefaults('qdrant')).toMatchObject({
			contentField: 'payload.text',
			vectorField: '',
			metadataField: 'payload.metadata'
		});
		expect(schemaDefaults('pgvector')).toMatchObject({
			contentField: 'text',
			vectorField: 'vector',
			metadataField: 'vmetadata',
			tableName: 'document_chunk'
		});
	});
});

describe('formFromItem', () => {
	it('reads the item and its connection, never the key, filling unset fields from the provider defaults', () => {
		const item = {
			id: 'k',
			name: 'KB',
			meta: { external: { connection_id: 'c1', source: { name: 'docs', config: { vector_field: 'v' } } } }
		};
		expect(connectionForItem([conn], item)).toBe(conn);
		expect(formFromItem(item, { ...conn, provider: 'pgvector' })).toMatchObject({
			name: 'KB',
			provider: 'pgvector',
			apiKey: '',
			timeout: 10,
			sourceName: 'docs',
			vectorField: 'v',
			contentField: 'text'
		});
	});
});

describe('connectionPayload', () => {
	it('bearer when a key is typed; {} when creating without one; null ("unchanged") when editing without one', () => {
		expect(connectionPayload({ ...ready, apiKey: 'k' }, null).auth_config).toEqual({ type: 'bearer', api_key: 'k' });
		expect(connectionPayload(ready, null).auth_config).toEqual({});
		expect(connectionPayload(ready, conn).auth_config).toBeNull();
	});
	it('pgvector never sends auth; the config holds only the timeout; the name falls back to the collection', () => {
		expect(connectionPayload({ ...ready, provider: 'pgvector', apiKey: 'k' }, conn).auth_config).toEqual({});
		expect(connectionPayload({ ...ready, provider: 'pgvector' }, null).config).toEqual({ timeout: 30 });
		expect(connectionPayload({ ...ready, name: ' ' }, null).name).toBe('docs');
	});
	it('sends the timeout typed, or 30 seconds when it is blank or not a number', () => {
		const timeout = (value: number) => connectionPayload({ ...ready, timeout: value }, null).config.timeout;
		expect(timeout(7)).toBe(7);
		expect(timeout(0)).toBe(30);
		expect(timeout(Number.NaN)).toBe(30);
	});
	it('keeps a disabled connection disabled', () => {
		expect(connectionPayload(ready, { ...conn, enabled: false }).enabled).toBe(false);
	});
});

describe('sourcePayload', () => {
	it('trims, leaves blanks out, and adds table fields only for pgvector', () => {
		expect(sourcePayload({ ...ready, contentField: ' payload.text ', metadataField: '' })).toEqual({
			type: 'collection',
			name: 'docs',
			config: { content_field: 'payload.text', document_id_field: 'id' }
		});
		expect(sourcePayload({ ...ready, provider: 'pgvector', ...schemaDefaults('pgvector') }).config).toMatchObject({
			table_name: 'document_chunk',
			collection_field: 'collection_name',
			vector_field: 'vector'
		});
	});
});

describe('canTest / canSave', () => {
	it('Qdrant can test without a vector field; pgvector cannot', () => {
		expect(canTest(ready)).toBe(true);
		expect(canTest({ ...ready, provider: 'pgvector', vectorField: '' })).toBe(false);
	});
	it('needs the query, and pgvector its table fields; saving also needs a name', () => {
		expect(canTest({ ...ready, testQuery: ' ' })).toBe(false);
		expect(canTest({ ...ready, provider: 'pgvector', vectorField: 'v', tableName: '' })).toBe(false);
		expect(canSave({ ...ready, name: '' })).toBe(false);
		expect(canSave(ready)).toBe(true);
	});
});

describe('togglePayload', () => {
	it('flips the flag, leaves auth alone, and turns a flagless connection off', () => {
		expect(togglePayload(conn)).toMatchObject({ enabled: false, auth_config: null, capabilities: { retrieve: true } });
		expect(togglePayload({ ...conn, enabled: false }).enabled).toBe(true);
		expect(togglePayload({ ...conn, enabled: undefined }).enabled).toBe(false);
	});
});

describe('missingFields', () => {
	it('lists what a test still needs, by provider, and the name for a save', () => {
		const blank = blankSourceForm();
		expect(missingFields(blank, false)).toEqual(['endpoint', 'sourceName', 'testQuery']);
		expect(missingFields(blank, true)[0]).toBe('name');
		const pg = {
			...blank,
			provider: 'pgvector' as const,
			...schemaDefaults('pgvector'),
			tableName: ' ',
			vectorField: ''
		};
		expect(missingFields(pg, false)).toEqual(['endpoint', 'sourceName', 'tableName', 'vectorField', 'testQuery']);
	});

	it('agrees with canTest and canSave', () => {
		const full = {
			...blankSourceForm(),
			name: 'Research',
			endpoint: 'https://q.example.com',
			sourceName: 'docs',
			testQuery: 'hello'
		};
		expect(missingFields(full, true)).toEqual([]);
		expect(canSave(full)).toBe(true);
	});
});
