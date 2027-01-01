"""The retrieval benchmark's dataset, the question drawn from it, and its scores (#1249)."""

import hashlib
import math

import pytest

from local_llm.benchmarks.evaluation.datasets import DatasetError
from local_llm.benchmarks.retrieval import dataset, metrics


def _hits(*places, out_of):
    return [f'right-{i}' if i in places else f'wrong-{i}' for i in range(1, out_of + 1)]


def test_a_document_with_two_chunks_counts_once_at_its_best_place():
    ranked = metrics.documents_in_order(['a', 'b', 'a', 'c', 'b'])
    assert ranked == ['a', 'b', 'c']
    got = metrics.score(ranked, {'a'}, depth=5)
    assert got['ndcg_at_10'] == 1.0
    with pytest.raises(ValueError, match='ranked twice'):
        metrics.score(['a', 'a'], {'a'}, depth=5)


def test_scores_against_a_hand_computed_case():
    # Right documents at places 2 and 4, and a third one that never came back.
    got = metrics.score(_hits(2, 4, out_of=10), {'right-2', 'right-4', 'missing'}, depth=10)
    assert got['recall_at_1'] == 0
    assert got['recall_at_3'] == pytest.approx(1 / 3)
    assert got['recall_at_5'] == got['recall_at_10'] == pytest.approx(2 / 3)
    assert got['reciprocal_rank'] == 0.5
    ideal = 1 + 1 / math.log2(3) + 0.5
    assert got['ndcg_at_10'] == pytest.approx((1 / math.log2(3) + 1 / math.log2(5)) / ideal)


def test_a_setup_that_returns_three_has_no_recall_at_five():
    got = metrics.score(_hits(1, out_of=3), {'right-1'}, depth=3)
    assert (got['recall_at_3'], got['recall_at_5'], got['recall_at_10']) == (1.0, None, None)
    nothing = metrics.score([], {'x'}, depth=3)
    assert (nothing['recall_at_3'], nothing['ndcg_at_10'], nothing['reciprocal_rank']) == (0, 0, 0)
    means = metrics.mean([got, nothing])
    assert (means['recall_at_3'], means['recall_at_5']) == (0.5, None)


DATA = dataset.Dataset(
    documents={f'd{i}': f'text {i}' for i in range(40)},
    queries={f'q{i}': f'claim {i}' for i in range(10)},
    relevant={f'q{i}': frozenset({f'd{i}', f'd{i + 10}'}) for i in range(10)},
)


def test_a_smaller_corpus_keeps_every_judged_document_and_is_drawn_the_same_way_again():
    asked = dataset.ask('scifact', DATA, queries=4, documents=15, seed=3)
    assert len(asked.queries) == 4 and len(asked.documents) == 15
    assert set().union(*asked.relevant.values()) <= set(asked.documents)
    assert asked == dataset.ask('scifact', DATA, queries=4, documents=15, seed=3)
    everything = dataset.ask('scifact', DATA)
    assert len(everything.documents) == 40 and len(everything.queries) == 10
    assert (
        len({asked.sha(), everything.sha(), dataset.ask('scifact', DATA, queries=4, documents=15, seed=4).sha()}) == 3
    )


def test_two_seeds_that_draw_everything_ask_one_question():
    assert dataset.ask('scifact', DATA, seed=1).sha() == dataset.ask('scifact', DATA, seed=2).sha()


def test_a_corpus_too_small_for_the_judged_documents_is_refused():
    with pytest.raises(DatasetError, match='too few'):
        dataset.ask('scifact', DATA, queries=4, documents=7)


@pytest.fixture
def tiny(monkeypatch, tmp_path):
    """A dataset of three files, served from a dict in place of Hugging Face."""
    import io

    import pyarrow as pa
    import pyarrow.parquet as pq

    def parquet(rows):
        out = io.BytesIO()
        pq.write_table(pa.Table.from_pylist(rows), out)
        return out.getvalue()

    files = {
        'corpus.parquet': parquet([{'_id': '1', 'title': 'T', 'text': 'body'}, {'_id': '2', 'title': '', 'text': 'x'}]),
        'queries.parquet': parquet(
            [{'_id': '7', 'title': '', 'text': 'claim'}, {'_id': '8', 'title': '', 'text': 'u'}]
        ),
        'test.tsv': b'query-id\tcorpus-id\tscore\n7\t1\t1\n7\t2\t0\n',
    }
    pins = {
        part: {
            'dataset': 'x/y',
            'revision': 'r',
            'path': name,
            'bytes': len(files[name]),
            'sha256': hashlib.sha256(files[name]).hexdigest(),
        }
        for part, name in zip(('corpus', 'queries', 'judgements'), files, strict=True)
    }
    monkeypatch.setattr(dataset, 'specs', lambda: {'tiny': {'id': 'tiny', 'files': pins}})
    monkeypatch.setattr(
        dataset.urllib.request, 'urlopen', lambda req, timeout: io.BytesIO(files[req.full_url.rsplit('/', 1)[1]])
    )
    return files, tmp_path


def test_fetch_then_read(tiny):
    _, base = tiny
    with pytest.raises(DatasetError, match='not downloaded'):
        dataset.read('tiny', base)
    dataset.fetch('tiny', base=base)
    got = dataset.read('tiny', base)
    assert got.documents == {'1': 'T\n\nbody', '2': 'x'}
    # Query 8 has no judgement, and a judgement of 0 is not an answer.
    assert got.queries == {'7': 'claim'}
    assert got.relevant == {'7': frozenset({'1'})}


def test_a_file_that_differs_from_its_pin_is_refused_and_nothing_is_kept(tiny):
    files, base = tiny
    files['test.tsv'] = files['test.tsv'].replace(b'7\t1', b'7\t2')
    with pytest.raises(DatasetError, match='pinned hash'):
        dataset.fetch('tiny', base=base)
    assert not dataset.fetched('tiny', base)
    assert list((base / 'retrieval').iterdir()) == []


def test_a_cancelled_fetch_keeps_nothing(tiny):
    _, base = tiny
    with pytest.raises(dataset.Cancelled):
        dataset.fetch('tiny', base=base, should_stop=lambda: True)
    assert list((base / 'retrieval').iterdir()) == []


def test_scifact_is_pinned():
    pinned = dataset.spec('scifact')
    assert set(pinned['files']) == {'corpus', 'queries', 'judgements'}
    assert all(len(f['revision']) == 40 and len(f['sha256']) == 64 for f in pinned['files'].values())
