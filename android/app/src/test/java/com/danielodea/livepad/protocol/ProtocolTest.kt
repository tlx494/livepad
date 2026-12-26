package com.danielodea.livepad.protocol

import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ProtocolTest {
    private val stroke = Stroke(
        id = "s1", pageId = "p1", tool = Tools.PEN, color = "#112233", width = 4.0,
        points = listOf(Point(1.0, 2.0, 0.5, 100), Point(3.0, 4.0, 0.7, 116)),
    )

    @Test fun encodesVersionAndType() {
        val obj = Protocol.encodeClientObject(StrokeAdd(stroke))
        assertEquals(1, obj["v"]!!.jsonPrimitive.content.toInt())
        assertEquals("stroke.add", obj["type"]!!.jsonPrimitive.content)
        assertEquals("s1", obj["stroke"]!!.jsonObject["id"]!!.jsonPrimitive.content)
    }

    @Test fun everyClientMessageRoundTrips() {
        val msgs: List<ClientMessage> = listOf(
            Hello("phone", "c1", null, 5.0), Ping(9.0), StrokeAdd(stroke), StrokeErase(listOf("s1")),
            Undo("c1"), Redo("c1"), PageAdd(Page("p2", 0.75)), PageSelect("p2"),
            SelectionAdd(Selection("sel1", "p1", listOf(XY(0.0, 0.0), XY(10.0, 0.0), XY(5.0, 8.0)), 1, 2)),
            TranscriptEdit("seg1", "hello"), TranscriptAdd(Segment("segp_1", "a door", final = true, src = "stt", t0 = 1, t1 = 2)), OptionPick("o1", 0.6), OptionPick(null), OptionRefine("o1"), OptionMore,
            Send("note"), LiveSet(true), MicState(true, 0.3), NoteAdd("n1", "typed", 77), BudgetExtend(2.0),
            PageRename("p2", "Front"), PageDelete("p2"), SessionUpdate("Arm", ""), SelectionRemove("sel1"),
            StrokeProgress("s2", "p1", Tools.PEN, "#112233", 4.0, stroke.points), Presence(true),
            SteerSet("p1", change = 40), SteerLock("p1", "change", true), SteerReset("p1", "sl_1"), SteerUse("p1", "sl_2"),
            SteerRemove("p1", "sl_1"), SteerCustom("p1", "sl_3", "like a poster"),
            ImageAdd(PlacedImage("im_1", "p1", "refs/im_1.png", 1.0, 2.0, 3.0, 4.0, 0.0, 1, 5)), ImageUpdate("im_1", x = 2.0), ImageRemove("im_1"),
            LayerShow("p1", listOf("picture"), false), LayerMerge("p1", "ly_1"), LayerDelete("p1", "ly_1"),
            LayerRestore(InkLayer("ly_1", "p1", 1, 0), listOf("s1")), PageRestore("p1"), PageMove("p1", 1), PageDuplicate("p1", "pg_2"),
            OptionPick("o1", 0.5, "gens/r1/o1.png"), ReviewVerdict("p1", "good", 5), ReviewVerdict("p1", null, 6),
            SessionImport("phone", "c1", 5.0, ImportedSession("ses_abc123", "T", null, listOf(Page("p1", 0.75)), "p1", listOf(stroke))),
        )
        assertEquals(Protocol.knownClientTypes.size, msgs.map { Protocol.typeOf(it) }.toSet().size)
        for (m in msgs) assertEquals(m, Protocol.decodeClient(Protocol.encodeClient(m)))
    }

    @Test fun decodesGpuAndClaude() {
        assertEquals(GpuMsg("warming"), Protocol.decodeServer("""{"v":1,"type":"gpu","state":"warming"}"""))
        assertEquals(ClaudeMsg("received", "looking", 5), Protocol.decodeServer("""{"v":1,"type":"claude","state":"received","text":"looking","t":5}"""))
    }

    @Test fun optionPickClearSendsExplicitNull() {
        val obj = Protocol.encodeClientObject(OptionPick(null))
        assertEquals(JsonNull, obj["optionId"])
    }

    @Test fun absentOptionalFieldsAreOmitted() {
        val obj = Protocol.encodeClientObject(Hello("phone", "c1", null, 5.0))
        assertTrue("sessionId" !in obj)
    }

    @Test fun unknownServerTypeIsIgnored() {
        assertNull(Protocol.decodeServer("""{"v":1,"type":"future.thing","x":1}"""))
    }

    @Test fun inventedFieldIsIgnoredAndInventedTypeIsNull() {
        assertEquals(Presence(true), Protocol.decodeClient("""{"v":1,"type":"presence","active":true,"future":{"x":1}}"""))
        assertEquals(GpuMsg("warming", 5000), Protocol.decodeServer("""{"v":1,"type":"gpu","state":"warming","etaMs":5000,"future":[1,2]}"""))
        assertNull(Protocol.decodeClient("""{"v":1,"type":"future.thing","x":1}"""))
        assertNull(Protocol.decodeServer("""{"v":1,"type":"op","rev":1,"by":"c","op":{"v":1,"type":"future.op"}}"""))
        val st = Protocol.decodeServer("""{"v":1,"type":"state","state":{"id":"x","pages":[{"id":"p1","aspect":1,"underlay":{"optionId":"o","opacity":0.5,"image":"g.png","future":1}}],"currentPageId":"p1","newThing":true}}""") as StateMsg
        assertEquals("g.png", st.state.pages[0].underlay?.image)
    }

    @Test fun decodesStrokeProgressAndSettings() {
        val p = Protocol.decodeServer("""{"v":1,"type":"stroke.progress","id":"s","pageId":"p","tool":"pen","color":"#000000","width":2,"points":[],"by":"c1"}""")
        assertEquals("c1", (p as StrokeProgressMsg).by)
        val s = Protocol.decodeServer("""{"v":1,"type":"settings","settings":{"options":4,"warmOnOpen":false,"capSessionAud":3,"capDayAud":8,"penIdleMs":1200,"secondGpu":false}}""")
        assertEquals(ServerSettings(4, false, 3.0, 8.0, 1200, false), (s as SettingsMsg).settings)
    }

    @Test fun decodesOpWithRevAndBy() {
        val text = """{"v":1,"type":"op","rev":7,"by":"c2","op":{"type":"stroke.erase","ids":["a","b"]}}"""
        val msg = Protocol.decodeServer(text) as OpMsg
        assertEquals(StrokeErase(listOf("a", "b")), msg.op)
        assertEquals(7L, msg.rev)
        assertEquals("c2", msg.by)
    }

    @Test fun decodesOpWithRevInsideOp() {
        val text = """{"v":1,"type":"op","op":{"type":"live.set","on":true,"rev":3,"by":"c9"}}"""
        val msg = Protocol.decodeServer(text) as OpMsg
        assertEquals(LiveSet(true), msg.op)
        assertEquals(3L, msg.rev)
        assertEquals("c9", msg.by)
    }

    @Test fun decodesStateWithMissingOptionalParts() {
        val text = """{"v":1,"type":"state","state":{"id":"x","title":"t","rev":1,
            "pages":[{"id":"p1","aspect":0.7}],"currentPageId":"p1","strokes":[],"selections":[],
            "segments":[],"rounds":[],"intents":[],"live":true,
            "budget":{"sessionAud":0.1,"capSessionAud":2,"dayAud":0.5,"capDayAud":10,"paused":false}}}"""
        val msg = Protocol.decodeServer(text) as StateMsg
        assertEquals("p1", msg.state.currentPageId)
        assertEquals(2.0, msg.state.budget.capSessionAud, 0.0)
    }
}
