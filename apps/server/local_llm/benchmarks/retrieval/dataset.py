"""benchmarks/retrieval/dataset.py - a public retrieval dataset: fetch it, read it, draw a question from it.

A dataset is documents, queries, and which documents answer each query. Its
files are pinned in `data/retrieval/<id>.toml` by commit, size and SHA-256,
fetched only when asked for, and refused when they differ from the pin. They
are kept under `<datasets>/retrieval/<id>/`.

A run rarely embeds the whole corpus: on a laptop's CPU that takes hours. So a
run asks a `Question`: some of the queries, every document judged for them,
and a seeded sample of the other documents to be told apart from those. Fewer
documents make an easier question, so its sha goes with every score, and
scores from two questions are never compared.
"""

from __future__ import annotations

import csv
import hashlib
import json
import os
import random
import shutil
import tomllib
import urllib.request
from collections.abc import Callable
from dataclasses import dataclass
from functools import cache
from pathlib import Path

from local_llm.benchmarks.evaluation.datasets import DatasetError, datasets_base_dir

SPECS_DIR = Path(__file__).resolve().parents[1] / 'data' / 'retrieval'
UA = {'User-Agent': 'local-llm/benchmarks (https://github.com/epittman23/local-llm)'}
TIMEOUT = 120
CHUNK = 1 << 20


class Cancelled(Exception):
    """The fetch was cancelled; nothing of it was kept."""


@dataclass(frozen=True)
class Dataset:
    documents: dict[str, str]
    queries: dict[str, str]
    relevant: dict[str, frozenset[str]]


@dataclass(frozen=True)
class Question:
    """What a setup is asked: these queries, over these documents."""

    dataset: str
    revision: str
    seed: int
    documents: dict[str, str]
    queries: dict[str, str]
    relevant: dict[str, frozenset[str]]

    def key(self) -> dict:
        """What scores must share to be compared."""
        ids = json.dumps([sorted(self.documents), sorted(self.queries)])
        return {
            'dataset': self.dataset,
            'revision': self.revision,
            'seed': self.seed,
            'documents': len(self.documents),
            'queries': len(self.queries),
            'ids_sha': hashlib.sha256(ids.encode()).hexdigest()[:16],
        }

    def sha(self) -> str:
        """Without the seed: two seeds that draw the same documents and queries ask the same question."""
        asked = {k: v for k, v in self.key().items() if k != 'seed'}
        return hashlib.sha256(json.dumps(asked, sort_keys=True).encode()).hexdigest()[:16]


@cache
def specs() -> dict[str, dict]:
    return {path.stem: tomllib.loads(path.read_text()) for path in sorted(SPECS_DIR.glob('*.toml'))}


def spec(name: str) -> dict:
    try:
        return specs()[name]
    except KeyError:
        raise DatasetError(f'no retrieval dataset {name!r}') from None


def revision(name: str) -> str:
    """One id for all of a dataset's pinned files."""
    shas = sorted(f['sha256'] for f in spec(name)['files'].values())
    return hashlib.sha256('\n'.join(shas).encode()).hexdigest()[:16]


def folder(name: str, base: Path | None = None) -> Path:
    return (base or datasets_base_dir()) / 'retrieval' / spec(name)['id']


def _file(name: str, part: str, base: Path | None) -> Path:
    return folder(name, base) / Path(spec(name)['files'][part]['path']).name


def fetched(name: str, base: Path | None = None) -> bool:
    """Whether every file is there at its pinned size; the hash is checked when it is fetched."""
    return all(
        (path := _file(name, part, base)).is_file() and path.stat().st_size == pin['bytes']
        for part, pin in spec(name)['files'].items()
    )


def _download(pin: dict, dest: Path, should_stop: Callable[[], bool]) -> None:
    url = f'https://huggingface.co/datasets/{pin["dataset"]}/resolve/{pin["revision"]}/{pin["path"]}'
    digest = hashlib.sha256()
    with (
        urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=TIMEOUT) as resp,
        open(dest, 'wb') as out,
    ):
        while block := resp.read(CHUNK):
            if should_stop():
                raise Cancelled()
            digest.update(block)
            out.write(block)
    if digest.hexdigest() != pin['sha256']:
        raise DatasetError(
            f'{pin["path"]} does not match its pinned hash '
            f'(sha256 {digest.hexdigest()[:12]}, expected {pin["sha256"][:12]})'
        )


def fetch(
    name: str,
    *,
    base: Path | None = None,
    progress: Callable[[str], None] = lambda message: None,
    should_stop: Callable[[], bool] = lambda: False,
) -> None:
    """Fetch every file of a dataset, all or nothing; does nothing when it is already there."""
    if fetched(name, base):
        progress(f'{name}: already downloaded')
        return
    final = folder(name, base)
    work = final.with_name(f'.{final.name}.partial')
    shutil.rmtree(work, ignore_errors=True)
    work.mkdir(parents=True)
    try:
        for pin in spec(name)['files'].values():
            progress(f'{name}: downloading {pin["path"]} ({pin["bytes"] / 2**20:.1f} MiB)')
            _download(pin, work / Path(pin['path']).name, should_stop)
        shutil.rmtree(final, ignore_errors=True)
        os.replace(work, final)
    finally:
        shutil.rmtree(work, ignore_errors=True)
    progress(f'{name}: downloaded')


def read(name: str, base: Path | None = None) -> Dataset:
    """The whole dataset: every document, and the queries that have judgements."""
    import pyarrow.parquet as pq

    if not fetched(name, base):
        raise DatasetError(f'{name} is not downloaded yet: fetch it first')
    documents = {
        # As BEIR's own models read a document: the title, then the text.
        str(row['_id']): f'{row["title"]}\n\n{row["text"]}'.strip()
        for row in pq.read_table(_file(name, 'corpus', base)).to_pylist()
    }
    relevant: dict[str, set[str]] = {}
    with open(_file(name, 'judgements', base), encoding='utf-8', newline='') as handle:
        for row in csv.DictReader(handle, delimiter='\t'):
            if int(row['score']) > 0:
                relevant.setdefault(row['query-id'], set()).add(row['corpus-id'])
    queries = {
        str(row['_id']): row['text']
        for row in pq.read_table(_file(name, 'queries', base)).to_pylist()
        if str(row['_id']) in relevant
    }
    missing = set().union(*relevant.values()) - set(documents) if relevant else set()
    if missing or len(queries) != len(relevant):
        raise DatasetError(f'{name} has judgements for documents or queries it does not hold')
    return Dataset(documents, queries, {q: frozenset(d) for q, d in relevant.items()})


def ask(
    name: str, data: Dataset, *, queries: int | None = None, documents: int | None = None, seed: int = 0
) -> Question:
    """Draw a question: `queries` of the queries, and a corpus of `documents`; None takes them all.

    The corpus always holds every document judged for the drawn queries, so a
    size too small for those is refused rather than quietly exceeded.
    """
    rng = random.Random(seed)
    ids = sorted(data.queries)
    drawn = sorted(rng.sample(ids, queries)) if queries is not None and queries < len(ids) else ids
    judged = set().union(*(data.relevant[q] for q in drawn))
    others = sorted(set(data.documents) - judged)
    if documents is not None and documents < len(data.documents):
        if documents < len(judged):
            raise DatasetError(
                f'{documents} documents are too few: the {len(drawn)} queries have {len(judged)} judged documents'
            )
        others = rng.sample(others, documents - len(judged))
    return Question(
        dataset=name,
        revision=revision(name),
        seed=seed,
        documents={d: data.documents[d] for d in sorted(judged | set(others))},
        queries={q: data.queries[q] for q in drawn},
        relevant={q: data.relevant[q] for q in drawn},
    )
