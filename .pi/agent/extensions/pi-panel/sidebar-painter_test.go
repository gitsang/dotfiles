// sidebar-painter_test.go — unit tests for painter focus resolution.
//
// Run with: GO111MODULE=off go test .   (or: go test sidebar-painter.go sidebar-painter_test.go)
package main

import (
	"reflect"
	"testing"
)

func testFrame(activePane string, rows []logicalRow, agents []agentRef) *frameMessage {
	return &frameMessage{
		Rows:               rows,
		Agents:             agents,
		ActivePaneByWindow: map[string]string{"@1": activePane},
	}
}

func TestFocusAgentIDsCollectsEveryAgentOnActivePane(t *testing.T) {
	agents := []agentRef{
		{AgentID: "agA", PaneID: "%5", WindowID: "@1"},
		{AgentID: "agB", PaneID: "%5", WindowID: "@1"},
		{AgentID: "agC", PaneID: "%6", WindowID: "@1"},
	}
	p := &painter{opts: options{window: "@1"}, paneID: "%2"}
	p.frame = testFrame("%5", nil, agents)
	ids := p.focusAgentIDs()
	if !ids["agA"] || !ids["agB"] {
		t.Fatalf("expected agA and agB focused on pane %%5, got %v", ids)
	}
	if ids["agC"] {
		t.Fatalf("agC on pane %%6 must not be focused: %v", ids)
	}
	if len(ids) != 2 {
		t.Fatalf("expected exactly 2 focused agents, got %v", ids)
	}
	// Moving the active pane focuses only agC.
	p.frame = testFrame("%6", nil, agents)
	ids = p.focusAgentIDs()
	if !ids["agC"] || ids["agA"] || ids["agB"] || len(ids) != 1 {
		t.Fatalf("expected only agC focused on pane %%6, got %v", ids)
	}
}

func TestFocusAgentIDsGuards(t *testing.T) {
	agents := []agentRef{{AgentID: "agA", PaneID: "%5", WindowID: "@1"}}
	p := &painter{opts: options{window: "@1"}, paneID: "%2"}
	if ids := p.focusAgentIDs(); ids != nil {
		t.Fatalf("nil frame must yield no focus ids, got %v", ids)
	}
	p.frame = testFrame("", nil, agents)
	if ids := p.focusAgentIDs(); len(ids) != 0 {
		t.Fatalf("empty active pane must yield no focus ids, got %v", ids)
	}
	p.frame = testFrame("%5", nil, agents)
	p.opts.window = ""
	if ids := p.focusAgentIDs(); len(ids) != 0 {
		t.Fatalf("empty window must yield no focus ids, got %v", ids)
	}
}

func TestVisibleLinesFocusesAllAgentsSharingActivePane(t *testing.T) {
	rows := []logicalRow{
		{Text: "Header", Focused: "HEADER-FOCUSED"},
		{Text: "plainA", Focused: "focA", AgentID: "agA"},
		{Text: "plainB", Focused: "focB", AgentID: "agB"},
		{Text: "plainC", Focused: "focC", AgentID: "agC"},
	}
	agents := []agentRef{
		{AgentID: "agA", PaneID: "%5", WindowID: "@1"},
		{AgentID: "agB", PaneID: "%5", WindowID: "@1"},
		{AgentID: "agC", PaneID: "%6", WindowID: "@1"},
	}
	p := &painter{opts: options{window: "@1"}, paneID: "%2", viewRows: 4}
	p.frame = testFrame("%5", rows, agents)
	got := p.visibleLines()
	want := []string{"Header", "focA", "focB", "plainC"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("active %%5: got %v, want %v", got, want)
	}
	// Moving the active pane to %6 focuses only agC; both shared-pane cards go plain.
	p.frame = testFrame("%6", rows, agents)
	got = p.visibleLines()
	want = []string{"Header", "plainA", "plainB", "focC"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("active %%6: got %v, want %v", got, want)
	}
}

func TestVisibleLinesSidebarFocusedHighlightsHeaderOnly(t *testing.T) {
	rows := []logicalRow{
		{Text: "Header", Focused: "HEADER-FOCUSED"},
		{Text: "plainA", Focused: "focA", AgentID: "agA"},
		{Text: "plainB", Focused: "focB", AgentID: "agB"},
	}
	agents := []agentRef{
		{AgentID: "agA", PaneID: "%5", WindowID: "@1"},
		{AgentID: "agB", PaneID: "%5", WindowID: "@1"},
	}
	p := &painter{opts: options{window: "@1"}, paneID: "%2", viewRows: 3}
	// Sidebar's own pane (%2) is active: header focused, every card plain.
	p.frame = testFrame("%2", rows, agents)
	got := p.visibleLines()
	want := []string{"HEADER-FOCUSED", "plainA", "plainB"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("sidebar focused: got %v, want %v", got, want)
	}
	// Even an agent record pointing at the sidebar pane itself stays plain while
	// the sidebar pane has focus.
	p.frame = testFrame("%2", rows, []agentRef{
		{AgentID: "agA", PaneID: "%2", WindowID: "@1"},
		{AgentID: "agB", PaneID: "%5", WindowID: "@1"},
	})
	got = p.visibleLines()
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("sidebar focused with self-pane agent: got %v, want %v", got, want)
	}
	// Active pane moves to the shared agent pane: header plain, both cards focused.
	p.frame = testFrame("%5", rows, agents)
	got = p.visibleLines()
	want = []string{"Header", "focA", "focB"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("agent pane focused: got %v, want %v", got, want)
	}
}
