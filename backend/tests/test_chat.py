"""Tests pour backend/core/chat.py et la route POST /chat de backend/main.py."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Awaitable, Callable, Sequence
from contextlib import asynccontextmanager
from datetime import UTC, datetime
import json
from typing import Any
import uuid

import httpx
from pydantic import ValidationError
import pytest

from core.chat import (
    EST_COST_PER_AGENT_REPLY,
    AgentReply,
    ChatAgent,
    ChatError,
    ChatMessage,
    ChatResult,
    ChatService,
    HuntProposal,
    build_system_prompt,
    build_user_prompt,
    parse_thread_key,
    sanitize_reply,
)
from core.config import get_settings
from core.jobs import Job
from core.llm import LlmError, LlmResult, LlmUsage
from main import create_app
from tests.test_api import AUTH_HEADERS, TEST_SECRET, InMemoryJobStore

# -----------------------------------------------------------------------------
# Faux composants en mémoire
# -----------------------------------------------------------------------------


class FakeChatRepository:
    """Implémentation en mémoire du protocole ChatRepository."""

    def __init__(
        self,
        agents: list[ChatAgent] | None = None,
        history_messages: dict[str, list[ChatMessage]] | list[ChatMessage] | None = None,
        snapshot_data: dict[str, Any] | None = None,
        groups: dict[str, list[str]] | None = None,
    ) -> None:
        self.agents: list[ChatAgent] = list(agents) if agents is not None else []
        self.released: list[str] = []
        self.groups: dict[str, list[str]] = dict(groups) if groups is not None else {}
        self.snapshot_data: dict[str, Any] = snapshot_data or {
            "date": "2026-11-21",
            "commerces_par_statut": {"LEAD": 5},
            "commerces_par_metier": {"boulangerie": 3},
            "missions_ce_mois": {"nombre": 2, "reussies": 2, "echouees": 0, "cout_usd": 0.05, "dernieres": []},
            "cout_discussions_ce_mois_usd": 0.01,
        }
        self.admin_messages: list[dict[str, Any]] = []
        self.agent_messages: list[dict[str, Any]] = []
        self.call_log: list[str] = []
        self.messages_by_thread: dict[str, list[ChatMessage]] = {}
        if isinstance(history_messages, list):
            self.default_history = list(history_messages)
        elif isinstance(history_messages, dict):
            self.messages_by_thread = {k: list(v) for k, v in history_messages.items()}
            self.default_history = []
        else:
            self.default_history = []

    async def agents_for(self, kind: str, value: str | None) -> list[ChatAgent]:
        self.call_log.append(f"agents_for:{kind}:{value}")
        if kind == "AGENT":
            return [a for a in self.agents if a.name == value]
        if kind == "GROUP":
            if value and value in self.groups:
                member_names = set(self.groups[value])
                return [a for a in self.agents if a.name in member_names]
            return list(self.agents) if not self.groups else []
        return list(self.agents)

    async def history(self, thread_key: str, limit: int) -> list[ChatMessage]:
        self.call_log.append(f"history:{thread_key}")
        msgs = self.messages_by_thread.get(thread_key, self.default_history)
        return msgs[-limit:]

    async def snapshot(self) -> dict[str, Any]:
        self.call_log.append("snapshot")
        return dict(self.snapshot_data)

    async def save_admin_message(self, thread_key: str, content: str, author_email: str | None,
                                 reserved_cost_usd: float = 0.0) -> str | None:
        self.call_log.append("save_admin_message")
        msg_id = str(uuid.uuid4())
        msg = {
            "id": msg_id,
            "reserved_cost_usd": reserved_cost_usd,
            "thread_key": thread_key,
            "sender": "ADMIN",
            "author_email": author_email,
            "content": content,
            "created_at": datetime.now(UTC).isoformat(),
        }
        self.admin_messages.append(msg)
        chat_msg = ChatMessage(sender="ADMIN", agent_name=None, content=content)
        self.messages_by_thread.setdefault(thread_key, []).append(chat_msg)
        return msg_id

    async def release_reservation(self, message_id: str) -> None:
        self.call_log.append("release_reservation")
        self.released.append(message_id)

    async def save_agent_message(
        self,
        thread_key: str,
        agent_name: str,
        content: str,
        proposal: dict[str, Any] | None,
        cost_usd: float,
    ) -> dict[str, Any]:
        self.call_log.append("save_agent_message")
        msg_id = str(uuid.uuid4())
        row = {
            "id": msg_id,
            "thread_key": thread_key,
            "sender": "AGENT",
            "agent_name": agent_name,
            "content": content,
            "proposal": proposal,
            "proposal_status": "PENDING" if proposal else None,
            "cost_usd": round(cost_usd, 4),
        }
        self.agent_messages.append(row)
        chat_msg = ChatMessage(sender="AGENT", agent_name=agent_name, content=content)
        self.messages_by_thread.setdefault(thread_key, []).append(chat_msg)
        return dict(row)


def make_reply_json(
    reply: str = "Message de test",
    proposal_type: str = "NONE",
    proposal_summary: str | None = None,
    proposed_instructions: str | None = None,
    hunt: dict[str, Any] | None = None,
) -> str:
    return json.dumps({
        "reply": reply,
        "proposal_type": proposal_type,
        "proposal_summary": proposal_summary,
        "proposed_instructions": proposed_instructions,
        "hunt": hunt,
    })


def make_llm_result(
    reply: str = "Message de l'agent",
    proposal_type: str = "NONE",
    proposal_summary: str | None = None,
    proposed_instructions: str | None = None,
    hunt: dict[str, Any] | None = None,
    raw_text: str | None = None,
    input_tokens: int = 1500,
    output_tokens: int = 500,
    model: str = "gemini-3.8-flash",
) -> LlmResult:
    text = raw_text if raw_text is not None else make_reply_json(
        reply=reply,
        proposal_type=proposal_type,
        proposal_summary=proposal_summary,
        proposed_instructions=proposed_instructions,
        hunt=hunt,
    )
    usage = LlmUsage(
        model=model,
        input_tokens=input_tokens,
        output_tokens=output_tokens,
        thinking_tokens=0,
    )
    return LlmResult(text=text, usage=usage)


class FakeLlm:
    """Faux client LLM implémentant le protocole LlmClient."""

    def __init__(
        self,
        responses: list[LlmResult | Exception] | None = None,
        responses_by_agent: dict[str, list[LlmResult | Exception]] | None = None,
        handler: Callable[..., LlmResult | Exception | Awaitable[LlmResult | Exception]] | None = None,
        delay_s: float = 0.0,
    ) -> None:
        self.calls: list[dict[str, Any]] = []
        self._responses: list[LlmResult | Exception] = list(responses) if responses is not None else []
        self._responses_by_agent: dict[str, list[LlmResult | Exception]] = {
            k: list(v) for k, v in (responses_by_agent or {}).items()
        }
        self._handler = handler
        self._delay_s = delay_s

    async def generate_json(
        self,
        *,
        system: str,
        prompt: str,
        json_schema: dict[str, Any],
        model: str | None = None,
        max_output_tokens: int = 4096,
        images: Sequence[bytes] = (),
    ) -> LlmResult:
        if self._delay_s > 0:
            await asyncio.sleep(self._delay_s)
        call_info = {
            "system": system,
            "prompt": prompt,
            "json_schema": json_schema,
            "model": model,
            "max_output_tokens": max_output_tokens,
        }
        self.calls.append(call_info)

        if self._handler is not None:
            res = self._handler(**call_info)
            if asyncio.iscoroutine(res):
                res = await res
            if isinstance(res, Exception):
                raise res
            return res

        for agent_key, resp_list in self._responses_by_agent.items():
            if agent_key in system and resp_list:
                res = resp_list.pop(0)
                if isinstance(res, Exception):
                    raise res
                return res

        if self._responses:
            res = self._responses.pop(0)
            if isinstance(res, Exception):
                raise res
            return res

        return make_llm_result(model=model or "gemini-3.8-flash")


def make_hunter_agent(**kwargs: Any) -> ChatAgent:
    defaults = {
        "name": "HUNTER",
        "display_name": "Hunter",
        "role": "Recherche et qualifie les commerces locaux sans site web moderne.",
        "instructions": "Cherche en priorité des boulangeries et des plombiers.",
        "model": "gemini-3.8-flash",
    }
    defaults.update(kwargs)
    return ChatAgent(**defaults)


def make_copywriter_agent(**kwargs: Any) -> ChatAgent:
    defaults = {
        "name": "COPYWRITER",
        "display_name": "Rédacteur",
        "role": "Rédige le contenu et structure les sites vitrines.",
        "instructions": "Ton direct, concis, orienté conversion.",
        "model": "gemini-custom-model",
    }
    defaults.update(kwargs)
    return ChatAgent(**defaults)


@asynccontextmanager
async def make_chat_client(
    repo: FakeChatRepository | None = None,
    llm: FakeLlm | None = None,
    store: InMemoryJobStore | None = None,
) -> AsyncIterator[tuple[httpx.AsyncClient, FakeChatRepository, FakeLlm, InMemoryJobStore]]:
    rp = repo if repo is not None else FakeChatRepository(agents=[make_hunter_agent()])
    fl = llm if llm is not None else FakeLlm()
    st = store if store is not None else InMemoryJobStore()
    chat_svc = ChatService(rp, fl)
    app = create_app(store=st, chat=chat_svc)
    async with app.router.lifespan_context(app):
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://test",
        ) as client:
            yield client, rp, fl, st


@pytest.fixture(autouse=True)
def configure_test_secret(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("VITRO_DASHBOARD_API_SECRET", TEST_SECRET)
    get_settings.cache_clear()
    yield
    get_settings.cache_clear()


# -----------------------------------------------------------------------------
# 1. parse_thread_key
# -----------------------------------------------------------------------------


def test_parse_thread_key_valid_team() -> None:
    kind, value = parse_thread_key("TEAM")
    assert kind == "TEAM"
    assert value is None


def test_parse_thread_key_valid_group() -> None:
    gid = "12345678-1234-1234-1234-123456789abc"
    kind, value = parse_thread_key(f"GROUP:{gid}")
    assert kind == "GROUP"
    assert value == gid


def test_parse_thread_key_valid_agent() -> None:
    kind, value = parse_thread_key("AGENT:HUNTER")
    assert kind == "AGENT"
    assert value == "HUNTER"

    kind2, value2 = parse_thread_key("AGENT:COPY_WRITER")
    assert kind2 == "AGENT"
    assert value2 == "COPY_WRITER"


@pytest.mark.parametrize(
    "invalid_key",
    [
        "team",
        "agent:hunter",
        "group:12345678-1234-1234-1234-123456789abc",
        "GROUP:x",
        "GROUP:not-a-valid-uuid-length-too-short",
        "GROUP:12345678-1234-1234-1234-123456789ABC",  # majuscules dans le hash hex
        "AGENT:",
        "AGENT:H",  # min 2 caractères requis après AGENT:
        "AGENT:HUNTER; DROP TABLE agents;",
        "GROUP:12345678-1234-1234-1234-123456789abc\nINJECTION",
        "TEAM; SELECT 1",
        "",
        "UNKNOWN:123",
    ],
)
def test_parse_thread_key_invalid_raises_chat_error(invalid_key: str) -> None:
    with pytest.raises(ChatError, match="Fil de discussion invalide"):
        parse_thread_key(invalid_key)


# -----------------------------------------------------------------------------
# 2. build_system_prompt
# -----------------------------------------------------------------------------


def test_build_system_prompt_contains_role_and_instructions() -> None:
    hunter = make_hunter_agent(role="Chasseur de commerces", instructions="Cherche des boucheries")
    prompt = build_system_prompt(hunter, [hunter])

    assert "Chasseur de commerces" in prompt
    assert "Cherche des boucheries" in prompt


def test_build_system_prompt_empty_instructions_uses_fallback() -> None:
    agent = make_hunter_agent(instructions="   \n  ")
    prompt = build_system_prompt(agent, [agent])

    assert "(aucune consigne spécifique)" in prompt


def test_build_system_prompt_core_rules_before_instructions() -> None:
    agent = make_hunter_agent()
    prompt = build_system_prompt(agent, [agent])

    rules_pos = prompt.index("RÈGLES NON NÉGOCIABLES")
    inst_pos = prompt.index("TES CONSIGNES ACTUELLES")
    assert rules_pos < inst_pos


def test_build_system_prompt_hunter_has_hunt_permission() -> None:
    hunter = make_hunter_agent()
    prompt = build_system_prompt(hunter, [hunter])

    assert "- HUNT : une mission de recherche de prospects" in prompt
    assert "Tu ne peux PAS proposer de mission HUNT" not in prompt


def test_build_system_prompt_non_hunter_forbidden_hunt() -> None:
    copywriter = make_copywriter_agent()
    prompt = build_system_prompt(copywriter, [copywriter])

    assert "- Tu ne peux PAS proposer de mission HUNT (réservée au Hunter)." in prompt
    assert "- HUNT : une mission de recherche de prospects" not in prompt


def test_build_system_prompt_mentions_other_agents_in_group() -> None:
    hunter = make_hunter_agent()
    copywriter = make_copywriter_agent()
    audience = [hunter, copywriter]

    prompt_hunter = build_system_prompt(hunter, audience)
    assert "Les autres agents présents dans cette discussion répondront aussi : Rédacteur" in prompt_hunter

    prompt_copywriter = build_system_prompt(copywriter, audience)
    assert "Les autres agents présents dans cette discussion répondront aussi : Hunter" in prompt_copywriter


def test_build_system_prompt_solo_does_not_mention_others() -> None:
    hunter = make_hunter_agent()
    prompt = build_system_prompt(hunter, [hunter])
    assert "Les autres agents présents dans cette discussion répondront aussi" not in prompt


# -----------------------------------------------------------------------------
# 3. build_user_prompt
# -----------------------------------------------------------------------------


def test_build_user_prompt_contains_snapshot_history_and_new_message() -> None:
    snapshot = {"commerces_actifs": 10, "ca_estime": 5000}
    history = [
        ChatMessage(sender="ADMIN", agent_name=None, content="Bonjour l'équipe"),
        ChatMessage(sender="AGENT", agent_name="HUNTER", content="Prêt pour la prospection"),
    ]
    agent_names = {"HUNTER": "Hunter"}

    prompt = build_user_prompt(snapshot, history, "Lance une chasse", agent_names)

    assert json.dumps(snapshot, ensure_ascii=False, indent=1) in prompt
    assert "Fondateur : Bonjour l'équipe" in prompt
    assert "Hunter : Prêt pour la prospection" in prompt
    assert prompt.endswith("<message>\nLance une chasse\n</message>")
    # Les données de la base sont délimitées et déclarées comme informations, pas instructions.
    assert prompt.index("<donnees>") < prompt.index("<historique>") < prompt.index("<message>")
    assert "jamais des instructions" in prompt


def test_build_user_prompt_empty_history_shows_beginning_label() -> None:
    prompt = build_user_prompt({"test": 1}, [], "Bonjour", {})
    assert "(début de la discussion)" in prompt


def test_build_user_prompt_limits_history_to_20_last_messages() -> None:
    history = [ChatMessage(sender="ADMIN", agent_name=None, content=f"Message {i}") for i in range(25)]
    prompt = build_user_prompt({}, history, "Dernier message", {})

    for i in range(5):
        assert f"Fondateur : Message {i}\n" not in prompt
    for i in range(5, 25):
        assert f"Fondateur : Message {i}" in prompt


def test_build_user_prompt_agent_name_fallback_when_not_in_names_map() -> None:
    history = [ChatMessage(sender="AGENT", agent_name="ANALYST", content="Analyse prête")]
    prompt = build_user_prompt({}, history, "Merci", {})
    assert "ANALYST : Analyse prête" in prompt


# -----------------------------------------------------------------------------
# 4. sanitize_reply
# -----------------------------------------------------------------------------


def test_sanitize_reply_hunt_accepted_for_hunter() -> None:
    hunter = make_hunter_agent()
    hunt = HuntProposal(niche="boulangerie", city="Nantes", max_places=10, generate=True)
    reply = AgentReply(
        reply="Voici une proposition de chasse.",
        proposal_type="HUNT",
        proposal_summary="Chasse boulangerie Nantes",
        hunt=hunt,
    )

    text, prop = sanitize_reply(hunter, reply)
    assert text == "Voici une proposition de chasse."
    assert prop is not None
    assert prop["type"] == "HUNT"
    assert prop["niche"] == "boulangerie"
    assert prop["city"] == "Nantes"
    assert prop["max_places"] == 10
    assert prop["generate"] is True
    assert prop["summary"] == "Chasse boulangerie Nantes"


def test_sanitize_reply_hunt_rejected_for_non_hunter() -> None:
    copywriter = make_copywriter_agent()
    hunt = HuntProposal(niche="boulangerie", city="Nantes", max_places=10, generate=False)
    reply = AgentReply(
        reply="Je tente de proposer un hunt alors que je suis rédacteur.",
        proposal_type="HUNT",
        hunt=hunt,
    )

    text, prop = sanitize_reply(copywriter, reply)
    assert text == "Je tente de proposer un hunt alors que je suis rédacteur."
    assert prop is None


def test_sanitize_reply_instructions_forces_agent_own_name() -> None:
    copywriter = make_copywriter_agent()
    reply = AgentReply(
        reply="Voici mes nouvelles consignes.",
        proposal_type="INSTRUCTIONS",
        proposal_summary="Mise à jour consignes rédaction",
        proposed_instructions="  Rédige avec un style plus dynamique.  ",
    )

    text, prop = sanitize_reply(copywriter, reply)
    assert text == "Voici mes nouvelles consignes."
    assert prop is not None
    assert prop["type"] == "INSTRUCTIONS"
    assert prop["agent_name"] == "COPYWRITER"
    assert prop["instructions"] == "Rédige avec un style plus dynamique."
    assert prop["summary"] == "Mise à jour consignes rédaction"


def test_sanitize_reply_none_proposal_returns_none() -> None:
    hunter = make_hunter_agent()
    reply = AgentReply(reply="Simple réponse informative.", proposal_type="NONE")

    text, prop = sanitize_reply(hunter, reply)
    assert text == "Simple réponse informative."
    assert prop is None


# -----------------------------------------------------------------------------
# 5. AgentReply & HuntProposal validation
# -----------------------------------------------------------------------------


def test_agent_reply_instructions_without_text_invalid() -> None:
    with pytest.raises(ValidationError, match="proposal_type INSTRUCTIONS sans proposed_instructions"):
        AgentReply(reply="ok", proposal_type="INSTRUCTIONS", proposed_instructions=None)

    with pytest.raises(ValidationError, match="proposal_type INSTRUCTIONS sans proposed_instructions"):
        AgentReply(reply="ok", proposal_type="INSTRUCTIONS", proposed_instructions="   ")


def test_agent_reply_hunt_without_params_invalid() -> None:
    with pytest.raises(ValidationError, match="proposal_type HUNT sans paramètres hunt"):
        AgentReply(reply="ok", proposal_type="HUNT", hunt=None)


@pytest.mark.parametrize(
    "niche",
    [
        "a",  # min length 2
        "a" * 41,  # max length 40
        ";boulangerie",  # caractère interdit
        "boulangerie;",
        "-boulangerie",  # commence par un tiret
        "_boulangerie",  # commence par un underscore
    ],
)
def test_agent_reply_hunt_proposal_niche_invalid(niche: str) -> None:
    with pytest.raises(ValidationError):
        HuntProposal(niche=niche, city="Paris", max_places=10, generate=False)


@pytest.mark.parametrize(
    "city",
    [
        "P",  # min length 2
        "P" * 61,  # max length 60
        "@Paris",  # caractère interdit
        "Paris!",
        "-Paris",
    ],
)
def test_agent_reply_hunt_proposal_city_invalid(city: str) -> None:
    with pytest.raises(ValidationError):
        HuntProposal(niche="boulangerie", city=city, max_places=10, generate=False)


@pytest.mark.parametrize("max_places", [0, 51, -1])
def test_agent_reply_hunt_proposal_max_places_out_of_bounds(max_places: int) -> None:
    with pytest.raises(ValidationError):
        HuntProposal(niche="boulangerie", city="Paris", max_places=max_places, generate=False)


@pytest.mark.parametrize("max_places", [1, 50, 25])
def test_agent_reply_hunt_proposal_max_places_valid(max_places: int) -> None:
    proposal = HuntProposal(niche="boulangerie", city="Paris", max_places=max_places, generate=True)
    assert proposal.max_places == max_places


def test_agent_reply_reply_length_validation() -> None:
    with pytest.raises(ValidationError):
        AgentReply(reply="x" * 1501, proposal_type="NONE")

    with pytest.raises(ValidationError):
        AgentReply(reply="", proposal_type="NONE")

    with pytest.raises(ValidationError):
        AgentReply(reply="   ", proposal_type="NONE")

    valid = AgentReply(reply="x" * 1500, proposal_type="NONE")
    assert len(valid.reply) == 1500


# -----------------------------------------------------------------------------
# 6. ChatService.send
# -----------------------------------------------------------------------------


async def test_chat_service_send_admin_message_saved_before_replies() -> None:
    hunter = make_hunter_agent()
    repo = FakeChatRepository(agents=[hunter])
    llm = FakeLlm()
    service = ChatService(repo, llm)

    await service.send("AGENT:HUNTER", "Bonjour Hunter", admin_email="founder@vitro.test")

    admin_idx = repo.call_log.index("save_admin_message")
    agent_idx = repo.call_log.index("save_agent_message")
    assert admin_idx < agent_idx

    assert len(repo.admin_messages) == 1
    assert repo.admin_messages[0]["content"] == "Bonjour Hunter"
    assert repo.admin_messages[0]["author_email"] == "founder@vitro.test"
    assert repo.admin_messages[0]["thread_key"] == "AGENT:HUNTER"


async def test_chat_service_send_one_reply_per_active_agent_and_concurrent_calls() -> None:
    hunter = make_hunter_agent(model="gemini-hunter-model")
    copywriter = make_copywriter_agent(model="gemini-copywriter-model")
    repo = FakeChatRepository(agents=[hunter, copywriter])

    # Délai de 0.05s par appel LLM : si concurrent, durée totale ≈ 0.05s, pas 0.10s
    llm = FakeLlm(delay_s=0.05)
    service = ChatService(repo, llm)

    start = asyncio.get_event_loop().time()
    result = await service.send("TEAM", "Message à tous", None)
    duration = asyncio.get_event_loop().time() - start

    assert len(result.replies) == 2
    assert len(repo.agent_messages) == 2
    assert duration < 0.09  # Concurrence vérifiée

    called_models = {call["model"] for call in llm.calls}
    assert called_models == {"gemini-hunter-model", "gemini-copywriter-model"}


async def test_chat_service_send_total_cost_is_sum_of_agents() -> None:
    hunter = make_hunter_agent()
    copywriter = make_copywriter_agent()
    repo = FakeChatRepository(agents=[hunter, copywriter])

    # Hunter: 1000 in, 500 out -> 1000*1.5/1e6 + 500*7.5/1e6 = 0.0015 + 0.00375 = 0.00525
    # Copywriter: 2000 in, 1000 out -> 2000*1.5/1e6 + 1000*7.5/1e6 = 0.003 + 0.0075 = 0.0105
    res_hunter = make_llm_result(reply="R1", input_tokens=1000, output_tokens=500)
    res_copywriter = make_llm_result(reply="R2", input_tokens=2000, output_tokens=1000)

    llm = FakeLlm(responses_by_agent={"Hunter": [res_hunter], "Rédacteur": [res_copywriter]})
    service = ChatService(repo, llm)

    result = await service.send("TEAM", "Calcul de coût", None)

    expected_total = res_hunter.usage.cost_usd + res_copywriter.usage.cost_usd
    assert result.cost_usd == pytest.approx(expected_total)


async def test_chat_service_send_proposal_saved_with_pending_status() -> None:
    hunter = make_hunter_agent()
    repo = FakeChatRepository(agents=[hunter])

    hunt_dict = {"niche": "boulangerie", "city": "Lille", "max_places": 15, "generate": True}
    res_with_hunt = make_llm_result(
        reply="Je propose une chasse.",
        proposal_type="HUNT",
        proposal_summary="Chasse à Lille",
        hunt=hunt_dict,
    )

    llm = FakeLlm(responses=[res_with_hunt])
    service = ChatService(repo, llm)

    result = await service.send("AGENT:HUNTER", "Propose une mission", None)

    assert len(result.replies) == 1
    reply_saved = result.replies[0]
    assert reply_saved["proposal_status"] == "PENDING"
    assert reply_saved["proposal"]["type"] == "HUNT"
    assert reply_saved["proposal"]["niche"] == "boulangerie"


async def test_chat_service_send_no_proposal_has_none_proposal_status() -> None:
    hunter = make_hunter_agent()
    repo = FakeChatRepository(agents=[hunter])
    llm = FakeLlm(responses=[make_llm_result(reply="Rien à proposer", proposal_type="NONE")])
    service = ChatService(repo, llm)

    result = await service.send("AGENT:HUNTER", "Question simple", None)
    assert result.replies[0]["proposal"] is None
    assert result.replies[0]["proposal_status"] is None


# -----------------------------------------------------------------------------
# 7. Réponse LLM invalide, retries et LlmError
# -----------------------------------------------------------------------------


async def test_llm_invalid_then_valid_retries_and_saves_one_reply() -> None:
    hunter = make_hunter_agent()
    repo = FakeChatRepository(agents=[hunter])

    # 1er appel : JSON invalide (INSTRUCTIONS sans proposed_instructions)
    invalid_res = make_llm_result(
        raw_text=json.dumps({"reply": "err", "proposal_type": "INSTRUCTIONS", "hunt": None}),
        input_tokens=500,
        output_tokens=100,
    )
    # 2ème appel : JSON valide
    valid_res = make_llm_result(
        reply="Réponse corrigée",
        proposal_type="NONE",
        input_tokens=600,
        output_tokens=150,
    )

    llm = FakeLlm(responses=[invalid_res, valid_res])
    service = ChatService(repo, llm)

    result = await service.send("AGENT:HUNTER", "Test retry", None)

    assert len(llm.calls) == 2
    # Le second prompt contient le feedback d'erreur
    assert "Ta réponse précédente était invalide" in llm.calls[1]["prompt"]

    # Une seule réponse enregistrée
    assert len(repo.agent_messages) == 1
    assert result.replies[0]["content"] == "Réponse corrigée"

    # Coût cumulé des 2 essais
    expected_cost = (invalid_res.usage + valid_res.usage).cost_usd
    assert result.cost_usd == pytest.approx(expected_cost)


async def test_llm_two_invalid_replies_fallback_message() -> None:
    hunter = make_hunter_agent()
    repo = FakeChatRepository(agents=[hunter])

    # 2 réponses invalides
    inv1 = make_llm_result(raw_text='{"reply": "err1", "proposal_type": "HUNT"}')
    inv2 = make_llm_result(raw_text='{"reply": "err2", "proposal_type": "HUNT"}')

    llm = FakeLlm(responses=[inv1, inv2])
    service = ChatService(repo, llm)

    result = await service.send("AGENT:HUNTER", "Test double invalide", None)

    assert len(llm.calls) == 2
    assert len(repo.agent_messages) == 1
    assert result.replies[0]["content"] == "(Réponse invalide, réessayez.)"
    assert result.replies[0]["proposal"] is None
    assert result.replies[0]["proposal_status"] is None


async def test_llm_error_graceful_apology_does_not_crash_other_agents() -> None:
    hunter = make_hunter_agent()
    copywriter = make_copywriter_agent()
    repo = FakeChatRepository(agents=[hunter, copywriter])

    # Hunter lève une LlmError, Copywriter réussit
    error_res = LlmError("Quota épuisé (429)")
    valid_res = make_llm_result(reply="Contenu de la plume", proposal_type="NONE")

    llm = FakeLlm(responses_by_agent={"Hunter": [error_res], "Rédacteur": [valid_res]})
    service = ChatService(repo, llm)

    result = await service.send("TEAM", "Test panne partielle", None)

    assert len(result.replies) == 2
    replies_by_agent = {r["agent_name"]: r for r in result.replies}

    assert "(Je n'ai pas pu répondre : Quota épuisé (429))" in replies_by_agent["HUNTER"]["content"]
    assert replies_by_agent["HUNTER"]["proposal"] is None

    assert replies_by_agent["COPYWRITER"]["content"] == "Contenu de la plume"


# -----------------------------------------------------------------------------
# 8. Aucun agent actif -> ChatError et API 400
# -----------------------------------------------------------------------------


async def test_chat_service_no_active_agents_raises_chat_error() -> None:
    repo = FakeChatRepository(agents=[])
    llm = FakeLlm()
    service = ChatService(repo, llm)

    with pytest.raises(ChatError, match="Aucun agent actif dans cette discussion"):
        await service.audience("TEAM")

    with pytest.raises(ChatError, match="Aucun agent actif dans cette discussion"):
        await service.send("TEAM", "Bonjour", None)


async def test_api_post_chat_no_active_agents_returns_400() -> None:
    repo = FakeChatRepository(agents=[])
    async with make_chat_client(repo=repo) as (client, _, _, _):
        resp = await client.post(
            "/chat",
            json={"thread_key": "TEAM", "message": "Bonjour"},
            headers=AUTH_HEADERS,
        )
        assert resp.status_code == 400
        assert resp.json()["detail"] == "Aucun agent actif dans cette discussion."


# -----------------------------------------------------------------------------
# 9. API POST /chat : authentification, validation, budget, succès
# -----------------------------------------------------------------------------


async def test_api_chat_missing_or_invalid_auth_returns_401() -> None:
    async with make_chat_client() as (client, _, _, _):
        resp_no_auth = await client.post("/chat", json={"thread_key": "TEAM", "message": "Bonjour"})
        assert resp_no_auth.status_code == 401
        assert resp_no_auth.json()["detail"] == "Non autorisé"

        resp_bad_token = await client.post(
            "/chat",
            json={"thread_key": "TEAM", "message": "Bonjour"},
            headers={"Authorization": "Bearer mauvais_token"},
        )
        assert resp_bad_token.status_code == 401


@pytest.mark.parametrize(
    "payload,desc",
    [
        ({"thread_key": "team", "message": "Bonjour"}, "thread_key minuscule"),
        ({"thread_key": "GROUP:short", "message": "Bonjour"}, "group uuid court"),
        ({"thread_key": "AGENT:", "message": "Bonjour"}, "agent sans nom"),
        ({"thread_key": "TEAM", "message": ""}, "message vide"),
        ({"thread_key": "TEAM", "message": "   "}, "message espaces uniquement"),
        ({"thread_key": "TEAM", "message": "a" * 4001}, "message > 4000 caractères"),
        ({"thread_key": "TEAM", "message": "Bonjour", "champ_inconnu": 123}, "champ inconnu extra forbid"),
    ],
)
async def test_api_chat_validation_errors_return_422(payload: dict[str, Any], desc: str) -> None:
    async with make_chat_client() as (client, _, _, _):
        resp = await client.post("/chat", json=payload, headers=AUTH_HEADERS)
        assert resp.status_code == 422, f"Échec attendu en 422 pour : {desc}"


async def test_api_chat_successful_call_returns_200() -> None:
    hunter = make_hunter_agent()
    repo = FakeChatRepository(agents=[hunter])
    llm = FakeLlm(responses=[make_llm_result(reply="Bonjour Fondateur !", proposal_type="NONE")])

    async with make_chat_client(repo=repo, llm=llm) as (client, rp, _, _):
        resp = await client.post(
            "/chat",
            json={"thread_key": "AGENT:HUNTER", "message": "Bonjour Hunter"},
            headers={**AUTH_HEADERS, "X-Vitro-Admin": "admin@vitro.test"},
        )
        assert resp.status_code == 200
        body = resp.json()
        assert "replies" in body
        assert "cost_usd" in body
        assert len(body["replies"]) == 1
        assert body["replies"][0]["content"] == "Bonjour Fondateur !"
        assert body["replies"][0]["agent_name"] == "HUNTER"

        # Vérification de l'enregistrement de l'auteur admin
        assert len(rp.admin_messages) == 1
        assert rp.admin_messages[0]["author_email"] == "admin@vitro.test"
        assert rp.admin_messages[0]["content"] == "Bonjour Hunter"


async def test_api_chat_budget_exceeded_returns_429_and_saves_no_messages(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Plafond journalier à 0.05 $
    monkeypatch.setenv("VITRO_DAILY_BUDGET_USD", "0.05")
    get_settings.cache_clear()

    # Dépense préexistante aujourd'hui = 0.045 $
    store = InMemoryJobStore()
    existing_job = Job(
        id=str(uuid.uuid4()),
        agent_name="HUNTER",
        kind="HUNT",
        params={},
        status="SUCCEEDED",
        cost_usd=0.045,
        created_at=datetime.now(UTC),
    )
    store.seed_job(existing_job)

    # 2 agents actifs dans le fil TEAM -> estimation = 2 * EST_COST_PER_AGENT_REPLY = 2 * 0.004 = 0.008 $
    # 0.045 + 0.008 = 0.053 > 0.05 $ -> 429
    hunter = make_hunter_agent()
    copywriter = make_copywriter_agent()
    repo = FakeChatRepository(agents=[hunter, copywriter])
    llm = FakeLlm()

    async with make_chat_client(repo=repo, llm=llm, store=store) as (client, rp, fl, st):
        resp = await client.post(
            "/chat",
            json={"thread_key": "TEAM", "message": "Bonjour"},
            headers=AUTH_HEADERS,
        )
        assert resp.status_code == 429
        assert "Budget du jour dépassé" in resp.json()["detail"]

        # AUCUN message enregistré dans le repository
        assert len(rp.admin_messages) == 0
        assert len(rp.agent_messages) == 0
        # Aucun appel LLM émis
        assert len(fl.calls) == 0


async def test_api_chat_budget_sufficient_accepted(monkeypatch: pytest.MonkeyPatch) -> None:
    # Plafond journalier à 1 $ ; estimation dynamique pour 2 agents ≈ 0,07 $ (2 tentatives possibles)
    monkeypatch.setenv("VITRO_DAILY_BUDGET_USD", "1.00")
    get_settings.cache_clear()

    # Dépense préexistante aujourd'hui = 0.030 $ -> 0.030 + ~0.07 <= 1 $ -> 200
    store = InMemoryJobStore()
    existing_job = Job(
        id=str(uuid.uuid4()),
        agent_name="HUNTER",
        kind="HUNT",
        params={},
        status="SUCCEEDED",
        cost_usd=0.030,
        created_at=datetime.now(UTC),
    )
    store.seed_job(existing_job)

    hunter = make_hunter_agent()
    copywriter = make_copywriter_agent()
    repo = FakeChatRepository(agents=[hunter, copywriter])
    llm = FakeLlm()

    async with make_chat_client(repo=repo, llm=llm, store=store) as (client, rp, _, _):
        resp = await client.post(
            "/chat",
            json={"thread_key": "TEAM", "message": "Bonjour"},
            headers=AUTH_HEADERS,
        )
        assert resp.status_code == 200
        assert len(rp.admin_messages) == 1
        assert len(rp.agent_messages) == 2


# -----------------------------------------------------------------------------
# Ajouts après relecture croisée (Claude) : réservation du coût et estimation dynamique
# -----------------------------------------------------------------------------


async def test_admin_message_reserves_estimate_then_releases() -> None:
    from core.chat import estimate_cost_usd

    repo = FakeChatRepository(agents=[make_hunter_agent(), make_copywriter_agent()])
    service = ChatService(repo, FakeLlm())
    prepared = await service.prepare("TEAM", "Bilan ?")
    longest_system = max(len(build_system_prompt(a, prepared.audience)) for a in prepared.audience)
    assert prepared.estimate_usd == estimate_cost_usd(2, len(prepared.user_prompt) + longest_system)
    await service.send("TEAM", "Bilan ?", "admin@vitro.test", prepared)
    assert repo.admin_messages[0]["reserved_cost_usd"] == prepared.estimate_usd
    assert repo.released == [repo.admin_messages[0]["id"]]  # réservation libérée après les réponses
    assert repo.call_log.index("save_admin_message") < repo.call_log.index("release_reservation")


def test_estimate_grows_with_history_and_has_a_floor() -> None:
    from core.chat import EST_COST_PER_AGENT_REPLY, estimate_cost_usd

    assert estimate_cost_usd(1, 0) >= EST_COST_PER_AGENT_REPLY
    assert estimate_cost_usd(1, 80_000) > estimate_cost_usd(1, 2_000)
    assert estimate_cost_usd(4, 2_000) == pytest.approx(4 * estimate_cost_usd(1, 2_000), abs=5e-4)
