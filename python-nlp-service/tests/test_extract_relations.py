import unittest
from unittest.mock import patch
from types import SimpleNamespace

from fastapi import HTTPException

from app.routers.extract import TextInput, extract_full, extract_relations


class FakeSentence:
    def __init__(self, text: str):
        self.text = text


class FakeEntity:
    def __init__(self, sentence: FakeSentence, text: str, label: str, start: int):
        self.sent = sentence
        self.text = text
        self.label_ = label
        self.start_char = start
        self.end_char = start + len(text)
        self._ = SimpleNamespace(kb_ents=[])


class FakeDoc:
    def __init__(self, text: str, specs: list[tuple[str, str, int]]):
        sentence = FakeSentence(text)
        self.ents = [FakeEntity(sentence, value, label, start) for value, label, start in specs]


class FakeNlp:
    def __init__(self, doc: FakeDoc, labels: tuple[str, ...]):
        self.doc = doc
        self.labels = labels

    def __call__(self, _text: str):
        return self.doc

    def get_pipe(self, name: str):
        if name != "ner":
            raise KeyError(name)
        return SimpleNamespace(labels=self.labels)


def occurrence(text: str, value: str, number: int = 1) -> int:
    start = -1
    for _ in range(number):
        start = text.index(value, start + 1)
    return start


class ExtractRelationSafetyTests(unittest.IsolatedAsyncioTestCase):
    async def run_relations(self, text: str, specs: list[tuple[str, str, int]]):
        doc = FakeDoc(text, specs)
        with patch("app.routers.extract.get_nlp", return_value=lambda _: doc):
            return await extract_relations(TextInput(text=text))

    async def run_full(self, text: str, specs: list[tuple[str, str, int]]):
        doc = FakeDoc(text, specs)
        with patch("app.routers.extract.get_nlp", return_value=lambda _: doc):
            return await extract_full(TextInput(text=text))

    async def test_negated_treatment_is_not_returned_as_an_affirmative_relation(self):
        text = "Prednisone does not treat chickenpox."
        specs = [
            ("Prednisone", "CHEMICAL", occurrence(text, "Prednisone")),
            ("chickenpox", "DISEASE", occurrence(text, "chickenpox")),
        ]
        self.assertEqual((await self.run_relations(text, specs)).relations, [])
        self.assertEqual((await self.run_full(text, specs)).relations, [])

    async def test_passive_treatment_keeps_the_drug_as_subject(self):
        text = "Chickenpox is treated with acyclovir."
        specs = [
            ("Chickenpox", "DISEASE", occurrence(text, "Chickenpox")),
            ("acyclovir", "CHEMICAL", occurrence(text, "acyclovir")),
        ]
        relations = (await self.run_relations(text, specs)).relations
        expected = [
            ("acyclovir", "TREATS", "Chickenpox"),
        ]
        self.assertEqual([(item.subject, item.predicate, item.object) for item in relations], expected)
        full = (await self.run_full(text, specs)).relations
        self.assertEqual([(item.subject, item.predicate, item.object) for item in full], expected)

    async def test_french_negation_does_not_hide_the_separate_positive_clause(self):
        text = "La prednisone ne traite pas la varicelle; l'acyclovir traite la varicelle."
        specs = [
            ("prednisone", "CHEMICAL", occurrence(text, "prednisone")),
            ("varicelle", "DISEASE", occurrence(text, "varicelle", 1)),
            ("acyclovir", "CHEMICAL", occurrence(text, "acyclovir")),
            ("varicelle", "DISEASE", occurrence(text, "varicelle", 2)),
        ]
        relations = (await self.run_relations(text, specs)).relations
        expected = [
            ("acyclovir", "TREATS", "varicelle"),
        ]
        self.assertEqual([(item.subject, item.predicate, item.object) for item in relations], expected)
        full = (await self.run_full(text, specs)).relations
        self.assertEqual([(item.subject, item.predicate, item.object) for item in full], expected)

    async def test_reference_case_keeps_only_the_two_explicit_treatment_clauses(self):
        text = "La cyclosporine traite le syndrome néphrotique. L'acyclovir traite la varicelle."
        specs = [
            ("cyclosporine", "CHEMICAL", occurrence(text, "cyclosporine")),
            ("syndrome néphrotique", "DISEASE", occurrence(text, "syndrome néphrotique")),
            ("acyclovir", "CHEMICAL", occurrence(text, "acyclovir")),
            ("varicelle", "DISEASE", occurrence(text, "varicelle")),
        ]
        expected = [
            ("cyclosporine", "TREATS", "syndrome néphrotique"),
            ("acyclovir", "TREATS", "varicelle"),
        ]
        relations = (await self.run_relations(text, specs)).relations
        self.assertEqual([(item.subject, item.predicate, item.object) for item in relations], expected)
        full = (await self.run_full(text, specs)).relations
        self.assertEqual([(item.subject, item.predicate, item.object) for item in full], expected)

    async def test_shingles_clause_cannot_be_borrowed_for_a_negated_chickenpox_claim(self):
        text = "Acyclovir treats shingles; prednisone does not treat chickenpox."
        specs = [
            ("Acyclovir", "CHEMICAL", occurrence(text, "Acyclovir")),
            ("shingles", "DISEASE", occurrence(text, "shingles")),
            ("prednisone", "CHEMICAL", occurrence(text, "prednisone")),
            ("chickenpox", "DISEASE", occurrence(text, "chickenpox")),
        ]
        expected = [("Acyclovir", "TREATS", "shingles")]
        relations = (await self.run_relations(text, specs)).relations
        self.assertEqual([(item.subject, item.predicate, item.object) for item in relations], expected)
        full = (await self.run_full(text, specs)).relations
        self.assertEqual([(item.subject, item.predicate, item.object) for item in full], expected)

    async def test_generic_scispacy_mentions_cannot_masquerade_as_an_empty_relation_result(self):
        text = "Acyclovir treats chickenpox."
        specs = [
            ("Acyclovir", "ENTITY", occurrence(text, "Acyclovir")),
            ("chickenpox", "ENTITY", occurrence(text, "chickenpox")),
        ]
        nlp = FakeNlp(FakeDoc(text, specs), ("ENTITY",))
        with patch("app.routers.extract.get_nlp", return_value=nlp):
            for endpoint in (extract_relations, extract_full):
                with self.assertRaises(HTTPException) as raised:
                    await endpoint(TextInput(text=text))
                self.assertEqual(raised.exception.status_code, 503)
                self.assertIn("CHEMICAL and DISEASE", raised.exception.detail)


if __name__ == "__main__":
    unittest.main()
