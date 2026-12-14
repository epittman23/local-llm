import { errorBody, errorDetail, requestError } from '@/lib/apis/errors';
import { WEBUI_API_BASE_URL } from '@/lib/constants';

export const createNewSkill = async (token: string, skill: object) => {
	let error = null;

	const res = await fetch(`${WEBUI_API_BASE_URL}/skills/create`, {
		method: 'POST',
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
			authorization: `Bearer ${token}`
		},
		body: JSON.stringify({
			...skill
		})
	})
		.then(async (res) => {
			if (!res.ok) throw await errorBody(res);
			return res.json();
		})
		.catch((err) => {
			error = errorDetail(err);
			console.error(err);
			return null;
		});

	if (error) {
		throw error;
	}

	return res;
};

export const getSkills = async (token: string = '', query: string | null = null) => {
	let error = null;

	const searchParams = new URLSearchParams();
	if (query) searchParams.append('query', query);

	const res = await fetch(`${WEBUI_API_BASE_URL}/skills/?${searchParams.toString()}`, {
		method: 'GET',
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
			authorization: `Bearer ${token}`
		}
	})
		.then(async (res) => {
			if (!res.ok) throw await errorBody(res);
			return res.json();
		})
		.then((json) => {
			return json;
		})
		.catch((err) => {
			error = errorDetail(err);
			console.error(err);
			return null;
		});

	if (error) {
		throw error;
	}

	return res;
};

export const getSkillList = async (token: string = '') => {
	let error = null;

	const res = await fetch(`${WEBUI_API_BASE_URL}/skills/list`, {
		method: 'GET',
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
			authorization: `Bearer ${token}`
		}
	})
		.then(async (res) => {
			if (!res.ok) throw await errorBody(res);
			return res.json();
		})
		.then((json) => {
			return json;
		})
		.catch((err) => {
			error = errorDetail(err);
			console.error(err);
			return null;
		});

	if (error) {
		throw error;
	}

	return res;
};

export const getSkillItems = async (
	token: string = '',
	query: string | null = null,
	viewOption: string | null = null,
	page: number | null = null,
	orderBy: string | null = null,
	direction: string | null = null
) => {
	let error = null;

	const searchParams = new URLSearchParams();
	if (query) searchParams.append('query', query);
	if (viewOption) searchParams.append('view_option', viewOption);
	if (page) searchParams.append('page', page.toString());
	if (orderBy) searchParams.append('order_by', orderBy);
	if (direction) searchParams.append('direction', direction);

	const res = await fetch(`${WEBUI_API_BASE_URL}/skills/list?${searchParams.toString()}`, {
		method: 'GET',
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
			authorization: `Bearer ${token}`
		}
	})
		.then(async (res) => {
			if (!res.ok) throw await errorBody(res);
			return res.json();
		})
		.then((json) => {
			return json;
		})
		.catch((err) => {
			error = requestError(err);
			console.error(err);
			return null;
		});

	if (error) {
		throw error;
	}

	return res;
};

export const exportSkills = async (token: string = '') => {
	let error = null;

	const res = await fetch(`${WEBUI_API_BASE_URL}/skills/export`, {
		method: 'GET',
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
			authorization: `Bearer ${token}`
		}
	})
		.then(async (res) => {
			if (!res.ok) throw await errorBody(res);
			return res.json();
		})
		.then((json) => {
			return json;
		})
		.catch((err) => {
			error = errorDetail(err);
			console.error(err);
			return null;
		});

	if (error) {
		throw error;
	}

	return res;
};

export const getSkillById = async (token: string, id: string) => {
	let error = null;

	const res = await fetch(`${WEBUI_API_BASE_URL}/skills/id/${id}`, {
		method: 'GET',
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
			authorization: `Bearer ${token}`
		}
	})
		.then(async (res) => {
			if (!res.ok) throw await errorBody(res);
			return res.json();
		})
		.then((json) => {
			return json;
		})
		.catch((err) => {
			error = errorDetail(err);
			console.error(err);
			return null;
		});

	if (error) {
		throw error;
	}

	return res;
};

export const updateSkillById = async (token: string, id: string, skill: object) => {
	let error = null;

	const res = await fetch(`${WEBUI_API_BASE_URL}/skills/id/${id}/update`, {
		method: 'POST',
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
			authorization: `Bearer ${token}`
		},
		body: JSON.stringify({
			...skill
		})
	})
		.then(async (res) => {
			if (!res.ok) throw await errorBody(res);
			return res.json();
		})
		.catch((err) => {
			error = errorDetail(err);
			console.error(err);
			return null;
		});

	if (error) {
		throw error;
	}

	return res;
};

export const updateSkillAccessGrants = async (token: string, id: string, accessGrants: any[]) => {
	let error = null;

	const res = await fetch(`${WEBUI_API_BASE_URL}/skills/id/${id}/access/update`, {
		method: 'POST',
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
			authorization: `Bearer ${token}`
		},
		body: JSON.stringify({
			access_grants: accessGrants
		})
	})
		.then(async (res) => {
			if (!res.ok) throw await errorBody(res);
			return res.json();
		})
		.catch((err) => {
			error = errorDetail(err);
			console.error(err);
			return null;
		});

	if (error) {
		throw error;
	}

	return res;
};

export const toggleSkillById = async (token: string, id: string) => {
	let error = null;

	const res = await fetch(`${WEBUI_API_BASE_URL}/skills/id/${id}/toggle`, {
		method: 'POST',
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
			authorization: `Bearer ${token}`
		}
	})
		.then(async (res) => {
			if (!res.ok) throw await errorBody(res);
			return res.json();
		})
		.then((json) => {
			return json;
		})
		.catch((err) => {
			error = errorDetail(err);
			console.error(err);
			return null;
		});

	if (error) {
		throw error;
	}

	return res;
};

export const deleteSkillById = async (token: string, id: string) => {
	let error = null;

	const res = await fetch(`${WEBUI_API_BASE_URL}/skills/id/${id}/delete`, {
		method: 'DELETE',
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
			authorization: `Bearer ${token}`
		}
	})
		.then(async (res) => {
			if (!res.ok) throw await errorBody(res);
			return res.json();
		})
		.then((json) => {
			return json;
		})
		.catch((err) => {
			error = errorDetail(err);
			console.error(err);
			return null;
		});

	if (error) {
		throw error;
	}

	return res;
};

export type SkillFileInfo = { path: string; size: number; sha256: string; updated_at: number };

export type SkillUploadPreview = {
	id: string;
	name: string;
	description: string;
	files: number;
	size: number;
	exists: boolean;
	can_replace: boolean;
	reason: string | null;
};

export type SkillUploadResult = { created: string[]; replaced: string[]; skipped: string[] };

/** Reads a skills response, throwing the server's `detail` on failure (never falsy). */
async function settle<T>(request: Promise<Response>, read: (res: Response) => Promise<T>): Promise<T> {
	let error = null;
	const res = await request
		.then(async (res) => {
			if (!res.ok) throw await errorBody(res);
			return read(res);
		})
		.catch((err) => {
			error = errorDetail(err);
			console.error(err);
			return null;
		});
	if (error) throw error;
	return res as T;
}

const headers = (token: string) => ({ Accept: 'application/json', authorization: `Bearer ${token}` });

/** Each path segment encoded, the slashes kept. */
const filePath = (path: string) => path.split('/').map(encodeURIComponent).join('/');

/** A multipart body: each file under `files`, named by its relative path (a picked folder keeps its structure). */
const filesBody = (files: File[]) => {
	const body = new FormData();
	for (const file of files) body.append('files', file, file.webkitRelativePath || file.name);
	return body;
};

export const getSkillFiles = (token: string, id: string) =>
	settle<SkillFileInfo[]>(
		fetch(`${WEBUI_API_BASE_URL}/skills/id/${encodeURIComponent(id)}/files`, { headers: headers(token) }),
		(res) => res.json()
	);

export const getSkillFile = (token: string, id: string, path: string) =>
	settle<Blob>(
		fetch(`${WEBUI_API_BASE_URL}/skills/id/${encodeURIComponent(id)}/files/${filePath(path)}`, {
			headers: headers(token)
		}),
		(res) => res.blob()
	);

export const addSkillFiles = (token: string, id: string, files: File[]) =>
	settle<SkillFileInfo[]>(
		fetch(`${WEBUI_API_BASE_URL}/skills/id/${encodeURIComponent(id)}/files`, {
			method: 'POST',
			headers: headers(token),
			body: filesBody(files)
		}),
		(res) => res.json()
	);

export const deleteSkillFile = (token: string, id: string, path: string) =>
	settle<boolean>(
		fetch(`${WEBUI_API_BASE_URL}/skills/id/${encodeURIComponent(id)}/files/${filePath(path)}`, {
			method: 'DELETE',
			headers: headers(token)
		}),
		(res) => res.json()
	);

export const downloadSkillZip = (token: string, id: string) =>
	settle<Blob>(
		fetch(`${WEBUI_API_BASE_URL}/skills/id/${encodeURIComponent(id)}/download`, { headers: headers(token) }),
		(res) => res.blob()
	);

/** Checks an upload and says what it would create or replace; writes nothing. */
export const previewSkillUpload = (token: string, files: File[]) => {
	const body = filesBody(files);
	body.append('confirm', 'false');
	return settle<{ skills: SkillUploadPreview[] }>(
		fetch(`${WEBUI_API_BASE_URL}/skills/upload`, { method: 'POST', headers: headers(token), body }),
		(res) => res.json()
	);
};

/** Writes the upload; `replace` lists the ids of existing skills to overwrite. */
export const uploadSkills = (token: string, files: File[], replace: string[]) => {
	const body = filesBody(files);
	body.append('confirm', 'true');
	for (const id of replace) body.append('replace', id);
	return settle<SkillUploadResult>(
		fetch(`${WEBUI_API_BASE_URL}/skills/upload`, { method: 'POST', headers: headers(token), body }),
		(res) => res.json()
	);
};
