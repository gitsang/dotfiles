// sidebar-painter.go — thin compiled viewer ("painter") for the pi-panel sidebar daemon.
//
// One painter runs per tmux sidebar pane. It holds no store watch, no renderer and
// no tmux polling: it connects to the sidebar daemon over a Unix domain socket
// (NDJSON), receives complete logical frames, applies local scroll/focus/row
// clipping, paints diffs to the terminal, and reports input (toggle via daemon,
// jump via direct tmux commands). If the daemon connection drops, the last frame
// is frozen on screen with a dim stale marker and the painter reconnects with
// backoff (500ms -> 5s), full-repainting once fresh frames arrive.
//
// Build: go build -o sidebar-painter sidebar-painter.go   (stdlib only, no go.mod)
package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"os/exec"
	"os/signal"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
	"unsafe"
)

const (
	protoVersion = 1
	clientName   = "painter"

	defaultWidth = 80
	maxWidth     = 500
	maxRows      = 500
	scrollStep   = 3

	maxMouseBuffer       = 4096
	maxPartialMouseLen   = 32
	reconnectBaseBackoff = 500 * time.Millisecond
	reconnectMaxBackoff  = 5 * time.Second
	dialTimeout          = 2 * time.Second
	tmuxTimeout          = 2 * time.Second

	rowTail = "\x1b[0m\x1b[K"

	staleLine       = "\x1b[2m… stale\x1b[0m"
	connectingLine  = "\x1b[2m… connecting\x1b[0m"
	mousePrefix     = "\x1b[<"
	mouseEnableSeq  = "\x1b[?1000h\x1b[?1006h"
	mouseDisableSeq = "\x1b[?1000l\x1b[?1006l"
	hideCursorSeq   = "\x1b[?25l"
	showCursorSeq   = "\x1b[?25h"
)

const usage = `usage: sidebar-painter --socket PATH [options]
  --socket PATH             daemon Unix socket (required)
  --window ID               tmux window id of this painter's own pane
  --all-sessions|--session  frame scope (default --all-sessions)
  --color|--no-color        request focused/colored row variants (default --no-color)
  --no-mouse                disable SGR mouse reporting
  --exit-when-empty SECONDS exit 0 after the store is empty for SECONDS (0 = never)
  --rows N / --cols N       viewport overrides (testing only; default from TIOCGWINSZ)
`

type options struct {
	socket               string
	window               string
	allSessions          bool
	color                bool
	mouse                bool
	exitWhenEmptySeconds int
	rows                 int
	cols                 int
}

func parseArgs(args []string) (options, error) {
	opts := options{allSessions: true, color: false, mouse: true}
	parseCount := func(flag, value string, max int) (int, error) {
		n, err := strconv.Atoi(value)
		if err != nil {
			return 0, fmt.Errorf("%s: invalid number %q", flag, value)
		}
		if n < 0 {
			n = 0
		}
		if n > max {
			n = max
		}
		return n, nil
	}
	for i := 0; i < len(args); i++ {
		arg := args[i]
		name := arg
		value := ""
		hasValue := false
		if strings.HasPrefix(arg, "--") {
			if eq := strings.IndexByte(arg, '='); eq >= 0 {
				name = arg[:eq]
				value = arg[eq+1:]
				hasValue = true
			}
		}
		takeValue := func() (string, error) {
			if hasValue {
				return value, nil
			}
			i++
			if i >= len(args) {
				return "", fmt.Errorf("%s requires a value", name)
			}
			return args[i], nil
		}
		switch name {
		case "--socket":
			v, err := takeValue()
			if err != nil {
				return opts, err
			}
			opts.socket = v
		case "--window":
			v, err := takeValue()
			if err != nil {
				return opts, err
			}
			opts.window = v
		case "--all-sessions":
			opts.allSessions = true
		case "--session":
			opts.allSessions = false
		case "--color":
			opts.color = true
		case "--no-color":
			opts.color = false
		case "--no-mouse":
			opts.mouse = false
		case "--exit-when-empty":
			v, err := takeValue()
			if err != nil {
				return opts, err
			}
			n, err := parseCount(name, v, 1<<30)
			if err != nil {
				return opts, err
			}
			opts.exitWhenEmptySeconds = n
		case "--rows":
			v, err := takeValue()
			if err != nil {
				return opts, err
			}
			n, err := parseCount(name, v, maxRows)
			if err != nil {
				return opts, err
			}
			opts.rows = n
		case "--cols":
			v, err := takeValue()
			if err != nil {
				return opts, err
			}
			n, err := parseCount(name, v, maxWidth)
			if err != nil {
				return opts, err
			}
			opts.cols = n
		case "-h", "--help":
			return opts, errHelp
		default:
			return opts, fmt.Errorf("unknown argument %q", arg)
		}
	}
	if opts.socket == "" {
		return opts, errors.New("--socket is required")
	}
	return opts, nil
}

var errHelp = errors.New("help requested")

// ---------------------------------------------------------------------------
// Wire types (see sidebar-protocol.ts)
// ---------------------------------------------------------------------------

type helloMessage struct {
	T           string `json:"t"`
	Proto       int    `json:"proto"`
	Client      string `json:"client"`
	PaneID      string `json:"paneId,omitempty"`
	WindowID    string `json:"windowId,omitempty"`
	AllSessions bool   `json:"allSessions"`
	Width       int    `json:"width"`
	Color       bool   `json:"color"`
}

type resizeMessage struct {
	T     string `json:"t"`
	Width int    `json:"width"`
}

type toggleMessage struct {
	T       string `json:"t"`
	AgentID string `json:"agentId"`
}

type logicalRow struct {
	Text      string `json:"text"`
	Focused   string `json:"focused"`
	AgentID   string `json:"agentId"`
	Animating bool   `json:"animating"`
}

type hit struct {
	Row      int    `json:"row"`
	Kind     string `json:"kind"`
	AgentID  string `json:"agentId"`
	PaneID   string `json:"paneId"`
	WindowID string `json:"windowId"`
	ServerID string `json:"serverId"`
}

type agentRef struct {
	AgentID  string `json:"agentId"`
	PaneID   string `json:"paneId"`
	WindowID string `json:"windowId"`
	ServerID string `json:"serverId"`
}

type frameMessage struct {
	T                  string            `json:"t"`
	Seq                int64             `json:"seq"`
	Width              int               `json:"width"`
	TotalRows          int               `json:"totalRows"`
	Animating          bool              `json:"animating"`
	Collapsed          []string          `json:"collapsed"`
	Rows               []logicalRow      `json:"rows"`
	Hits               []hit             `json:"hits"`
	Agents             []agentRef        `json:"agents"`
	ActivePaneByWindow map[string]string `json:"activePaneByWindow"`
	StoreRecordCount   int               `json:"storeRecordCount"`
}

const (
	eventHelloOK = "hello_ok"
	eventFrame   = "frame"
	eventPong    = "pong"
	eventBye     = "bye"
	eventError   = "error"
)

type daemonEvent struct {
	connID  int
	kind    string
	frame   *frameMessage
	proto   int
	pid     int
	seq     int64
	reason  string
	message string
	err     error
}

func decodeDaemonLine(line []byte) *daemonEvent {
	var head struct {
		T string `json:"t"`
	}
	if err := json.Unmarshal(line, &head); err != nil {
		return nil
	}
	switch head.T {
	case eventHelloOK:
		var m struct {
			Proto int   `json:"proto"`
			Pid   int   `json:"pid"`
			Seq   int64 `json:"seq"`
		}
		if err := json.Unmarshal(line, &m); err != nil {
			return nil
		}
		return &daemonEvent{kind: eventHelloOK, proto: m.Proto, pid: m.Pid, seq: m.Seq}
	case eventFrame:
		var m frameMessage
		if err := json.Unmarshal(line, &m); err != nil {
			return nil
		}
		return &daemonEvent{kind: eventFrame, frame: &m}
	case eventPong:
		var m struct {
			Seq int64 `json:"seq"`
		}
		if err := json.Unmarshal(line, &m); err != nil {
			return nil
		}
		return &daemonEvent{kind: eventPong, seq: m.Seq}
	case eventBye:
		var m struct {
			Reason string `json:"reason"`
		}
		if err := json.Unmarshal(line, &m); err != nil {
			return nil
		}
		return &daemonEvent{kind: eventBye, reason: m.Reason}
	case eventError:
		var m struct {
			Message string `json:"message"`
		}
		if err := json.Unmarshal(line, &m); err != nil {
			return nil
		}
		return &daemonEvent{kind: eventError, message: m.Message}
	default:
		return nil
	}
}

func readDaemon(conn net.Conn, connID int, events chan<- daemonEvent) {
	reader := bufio.NewReaderSize(conn, 64*1024)
	for {
		line, err := reader.ReadBytes('\n')
		if trimmed := bytes.TrimSpace(line); len(trimmed) > 0 {
			if ev := decodeDaemonLine(trimmed); ev != nil {
				ev.connID = connID
				events <- *ev
			}
		}
		if err != nil {
			events <- daemonEvent{connID: connID, kind: "read_error", err: err}
			return
		}
	}
}

// ---------------------------------------------------------------------------
// paintDiff (mirrors sidebar-cli.ts)
// ---------------------------------------------------------------------------

// paintDiff diff-paints `lines` over the previous frame `prev` (empty = nothing
// painted yet). Returns "" when nothing changed. Never emits ED(2) (ESC[2J),
// which tmux turns into a screen scroll-up that fills pane scrollback.
func paintDiff(prev, lines []string) string {
	first := len(prev) == 0 && len(lines) > 0
	var b strings.Builder
	for i := 0; i < len(lines); i++ {
		line := lines[i]
		if !first && i < len(prev) && prev[i] == line {
			continue
		}
		b.WriteString("\x1b[")
		b.WriteString(strconv.Itoa(i + 1))
		b.WriteString(";1H")
		b.WriteString(line)
		b.WriteString(rowTail)
	}
	if first {
		b.WriteString("\x1b[")
		b.WriteString(strconv.Itoa(len(lines) + 1))
		b.WriteString(";1H\x1b[J")
	} else if len(lines) < len(prev) {
		for i := len(lines); i < len(prev); i++ {
			b.WriteString("\x1b[")
			b.WriteString(strconv.Itoa(i + 1))
			b.WriteString(";1H")
			b.WriteString(rowTail)
		}
	}
	if b.Len() == 0 {
		return ""
	}
	return "\x1b[H" + b.String()
}

// ---------------------------------------------------------------------------
// Mouse input parser (mirrors sidebar-cli.ts feedMouseInput)
// ---------------------------------------------------------------------------

type inputKind int

const (
	inputClick inputKind = iota
	inputScroll
	inputQuit
)

type inputEvent struct {
	kind inputKind
	row  int // 0-based viewport row of a left click
	dir  int // scroll direction (-1 up, +1 down)
}

type mouseParser struct {
	buf string
}

func (p *mouseParser) feed(chunk string, emit func(inputEvent)) {
	buffer := p.buf + chunk
	if len(buffer) > maxMouseBuffer {
		buffer = buffer[len(buffer)-maxMouseBuffer:]
	}
	index := 0
	for {
		rel := strings.Index(buffer[index:], mousePrefix)
		if rel < 0 {
			tail := buffer[index:]
			switch {
			case strings.HasSuffix(tail, mousePrefix):
				p.buf = mousePrefix
			case strings.HasSuffix(tail, "\x1b["):
				p.buf = "\x1b["
			case strings.HasSuffix(tail, "\x1b"):
				p.buf = "\x1b"
			default:
				p.buf = ""
			}
			return
		}
		start := index + rel
		rest := buffer[start:]
		if button, y, final, consumed, ok := parseMouseSequence(rest); ok {
			if final == 'M' {
				switch button {
				case 0:
					if y >= 1 {
						emit(inputEvent{kind: inputClick, row: y - 1})
					}
				case 64:
					emit(inputEvent{kind: inputScroll, dir: -1})
				case 65:
					emit(inputEvent{kind: inputScroll, dir: 1})
				}
			}
			index = start + consumed
			continue
		}
		if len(rest) < maxPartialMouseLen && isPartialMouseSequence(rest) {
			p.buf = rest
			return
		}
		index = start + len(mousePrefix)
	}
}

// parseMouseSequence parses `\x1b[<b;x;y` followed by `M` or `m`, returning the
// button, the y coordinate (1-based), the final byte and the bytes consumed.
func parseMouseSequence(s string) (button, y int, final byte, consumed int, ok bool) {
	if !strings.HasPrefix(s, mousePrefix) {
		return 0, 0, 0, 0, false
	}
	i := len(mousePrefix)
	readNum := func() (int, bool) {
		start := i
		for i < len(s) && s[i] >= '0' && s[i] <= '9' {
			i++
		}
		if i == start {
			return 0, false
		}
		n, err := strconv.Atoi(s[start:i])
		if err != nil {
			return 0, false
		}
		return n, true
	}
	b, ok := readNum()
	if !ok || i >= len(s) || s[i] != ';' {
		return 0, 0, 0, 0, false
	}
	i++
	if _, ok := readNum(); !ok || i >= len(s) || s[i] != ';' {
		return 0, 0, 0, 0, false
	}
	i++
	yy, ok := readNum()
	if !ok || i >= len(s) {
		return 0, 0, 0, 0, false
	}
	f := s[i]
	if f != 'M' && f != 'm' {
		return 0, 0, 0, 0, false
	}
	return b, yy, f, i + 1, true
}

// isPartialMouseSequence matches the prefix of a mouse sequence that may still
// be completed by the next read: `\x1b[<` + up to three numeric groups (each
// at most 4 digits) separated by `;`.
func isPartialMouseSequence(s string) bool {
	if !strings.HasPrefix(s, mousePrefix) {
		return false
	}
	rest := s[len(mousePrefix):]
	groups := strings.Split(rest, ";")
	if len(groups) > 3 {
		return false
	}
	for _, group := range groups {
		if len(group) > 4 {
			return false
		}
		for i := 0; i < len(group); i++ {
			if group[i] < '0' || group[i] > '9' {
				return false
			}
		}
	}
	return true
}

func readInput(ch chan<- inputEvent) {
	buf := make([]byte, 4096)
	var parser mouseParser
	for {
		n, err := os.Stdin.Read(buf)
		if n > 0 {
			text := string(buf[:n])
			parser.feed(text, func(ev inputEvent) {
				ch <- ev
			})
			// Raw mode disables ISIG, so Ctrl-C arrives as a byte instead of SIGINT.
			if strings.ContainsRune(text, '\x03') {
				ch <- inputEvent{kind: inputQuit}
				return
			}
		}
		if err != nil {
			return
		}
	}
}

// ---------------------------------------------------------------------------
// Terminal: termios raw mode + window size
// ---------------------------------------------------------------------------

type winsize struct {
	Row    uint16
	Col    uint16
	Xpixel uint16
	Ypixel uint16
}

func getWinsize(fd uintptr) (rows, cols int, ok bool) {
	var ws winsize
	_, _, errno := syscall.Syscall(syscall.SYS_IOCTL, fd, uintptr(syscall.TIOCGWINSZ), uintptr(unsafe.Pointer(&ws)))
	if errno != 0 {
		return 0, 0, false
	}
	return int(ws.Row), int(ws.Col), true
}

func getTermios(fd uintptr) (syscall.Termios, bool) {
	var t syscall.Termios
	_, _, errno := syscall.Syscall(syscall.SYS_IOCTL, fd, uintptr(syscall.TCGETS), uintptr(unsafe.Pointer(&t)))
	if errno != 0 {
		return t, false
	}
	return t, true
}

func setTermios(fd uintptr, t *syscall.Termios) bool {
	_, _, errno := syscall.Syscall(syscall.SYS_IOCTL, fd, uintptr(syscall.TCSETS), uintptr(unsafe.Pointer(t)))
	return errno == 0
}

// makeRaw puts fd into cfmakeraw-style mode (cf. node's stdin.setRawMode(true)).
func makeRaw(fd uintptr) (syscall.Termios, bool) {
	saved, ok := getTermios(fd)
	if !ok {
		return saved, false
	}
	raw := saved
	raw.Iflag &^= syscall.IGNBRK | syscall.BRKINT | syscall.PARMRK | syscall.ISTRIP | syscall.INLCR | syscall.IGNCR | syscall.ICRNL | syscall.IXON
	raw.Oflag &^= syscall.OPOST
	raw.Lflag &^= syscall.ECHO | syscall.ECHONL | syscall.ICANON | syscall.ISIG | syscall.IEXTEN
	raw.Cflag &^= syscall.CSIZE | syscall.PARENB
	raw.Cflag |= syscall.CS8
	raw.Cc[syscall.VMIN] = 1
	raw.Cc[syscall.VTIME] = 0
	if !setTermios(fd, &raw) {
		return saved, false
	}
	return saved, true
}

func writeAll(f *os.File, s string) {
	if s == "" {
		return
	}
	data := []byte(s)
	for len(data) > 0 {
		n, err := f.Write(data)
		if err != nil {
			return
		}
		data = data[n:]
	}
}

// ---------------------------------------------------------------------------
// tmux helpers for click-to-jump (mirrors sidebar-cli.ts jumpToHit)
// ---------------------------------------------------------------------------

var serverIDRe = regexp.MustCompile(`^(.*,[1-9]\d*),\d+$`)

// tmuxServerID mirrors tmuxServerId(tmuxEnvironment) in sidebar-cli.ts.
func tmuxServerID(tmuxEnv string) string {
	if tmuxEnv == "" {
		return ""
	}
	if m := serverIDRe.FindStringSubmatch(tmuxEnv); m != nil {
		return m[1]
	}
	return tmuxEnv
}

func runTmux(args ...string) string {
	ctx, cancel := context.WithTimeout(context.Background(), tmuxTimeout)
	defer cancel()
	out, err := exec.CommandContext(ctx, "tmux", args...).Output()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}

func nonEmptyLines(output string) []string {
	var lines []string
	for _, raw := range strings.Split(output, "\n") {
		line := strings.TrimSpace(raw)
		if line != "" {
			lines = append(lines, line)
		}
	}
	return lines
}

// ---------------------------------------------------------------------------
// Painter state machine
// ---------------------------------------------------------------------------

type painter struct {
	opts     options
	paneID   string
	serverID string

	viewRows int
	viewCols int

	conn        net.Conn
	writeMu     sync.Mutex
	frame       *frameMessage
	scrollOff   int
	lastPainted []string
	stale       bool
}

// maxScrollOffset is the largest allowed scrollOffset for the current frame.
func (p *painter) maxScrollOffset() int {
	if p.frame == nil {
		return 0
	}
	maxScroll := len(p.frame.Rows) - p.viewRows
	if p.viewRows <= 0 || maxScroll < 0 {
		maxScroll = 0
	}
	return maxScroll
}

func (p *painter) clampScroll() {
	if p.scrollOff < 0 {
		p.scrollOff = 0
	}
	if maxScroll := p.maxScrollOffset(); p.scrollOff > maxScroll {
		p.scrollOff = maxScroll
	}
}

// focusAgentIDs returns the ids of every agent whose tmux pane is the active
// pane of this painter's window. Several agents can share one pane (e.g. two pi
// processes that lived in the same pane), so all of them are focused. When the
// sidebar pane itself has focus, no agent card is focused (header only).
func (p *painter) focusAgentIDs() map[string]bool {
	if p.frame == nil || p.opts.window == "" {
		return nil
	}
	active := p.frame.ActivePaneByWindow[p.opts.window]
	if active == "" || p.sidebarFocused() {
		return nil
	}
	ids := make(map[string]bool)
	for _, agent := range p.frame.Agents {
		if agent.PaneID != "" && agent.PaneID == active {
			ids[agent.AgentID] = true
		}
	}
	return ids
}

// sidebarFocused reports whether this painter's own pane is the active pane of
// its tmux window (the sidebar panel itself has focus).
func (p *painter) sidebarFocused() bool {
	if p.frame == nil || p.opts.window == "" || p.paneID == "" {
		return false
	}
	return p.frame.ActivePaneByWindow[p.opts.window] == p.paneID
}

// visibleLines renders the current viewport: local scroll slicing, focus variant
// selection and (when stale) the dim stale marker on the last visible row.
func (p *painter) visibleLines() []string {
	if p.frame == nil {
		return nil
	}
	p.clampScroll()
	rows := p.frame.Rows
	total := len(rows)
	scroll := p.scrollOff
	if scroll > total {
		scroll = total
	}
	count := total - scroll
	if p.viewRows > 0 && count > p.viewRows {
		count = p.viewRows
	}
	if count < 0 {
		count = 0
	}
	focusIDs := p.focusAgentIDs()
	sidebarFocused := p.sidebarFocused()
	lines := make([]string, 0, count)
	for i := scroll; i < scroll+count; i++ {
		row := rows[i]
		text := row.Text
		if row.Focused != "" {
			if row.AgentID != "" {
				if focusIDs[row.AgentID] {
					text = row.Focused
				}
			} else if sidebarFocused {
				text = row.Focused
			}
		}
		lines = append(lines, text)
	}
	if p.stale {
		if len(lines) == 0 {
			lines = append(lines, staleLine)
		} else {
			lines[len(lines)-1] = staleLine
		}
	}
	return lines
}

func (p *painter) repaint() {
	lines := p.visibleLines()
	chunk := paintDiff(p.lastPainted, lines)
	if chunk == "" {
		return
	}
	writeAll(os.Stdout, chunk)
	if len(lines) == 0 {
		p.lastPainted = nil
	} else {
		p.lastPainted = append([]string(nil), lines...)
	}
}

// send writes one NDJSON client message to the daemon connection.
func (p *painter) send(v any) {
	data, err := json.Marshal(v)
	if err != nil {
		return
	}
	data = append(data, '\n')
	p.writeMu.Lock()
	defer p.writeMu.Unlock()
	conn := p.conn
	if conn == nil {
		return
	}
	_ = conn.SetWriteDeadline(time.Now().Add(dialTimeout))
	_, _ = conn.Write(data)
}

func (p *painter) sendHello() {
	p.send(helloMessage{
		T:           "hello",
		Proto:       protoVersion,
		Client:      clientName,
		PaneID:      p.paneID,
		WindowID:    p.opts.window,
		AllSessions: p.opts.allSessions,
		Width:       p.viewCols,
		Color:       p.opts.color,
	})
}

func (p *painter) sendResize() {
	p.send(resizeMessage{T: "resize", Width: p.viewCols})
}

func (p *painter) sendToggle(agentID string) {
	if agentID == "" {
		return
	}
	p.send(toggleMessage{T: "toggle", AgentID: agentID})
}

// jumpToHit moves the tmux client(s) to the agent's pane, mirroring node's
// jumpToHit: cross-session targets switch attached clients, same-session
// targets select the window then the pane.
func (p *painter) jumpToHit(h *hit) {
	if h.ServerID != "" && h.ServerID != p.serverID {
		return
	}
	if h.PaneID == "" {
		return
	}
	if p.paneID != "" {
		selfSession := runTmux("display-message", "-p", "-t", p.paneID, "#{session_id}")
		targetSession := runTmux("display-message", "-p", "-t", h.PaneID, "#{session_id}")
		if selfSession != "" && targetSession != "" && selfSession != targetSession {
			clients := nonEmptyLines(runTmux("list-clients", "-t", selfSession, "-F", "#{client_name}"))
			if len(clients) > 0 {
				for _, client := range clients {
					// `-t <pane>` switches session, current window and active pane.
					runTmux("switch-client", "-c", client, "-t", h.PaneID)
				}
				return
			}
		}
	}
	if h.WindowID != "" {
		runTmux("select-window", "-t", h.WindowID)
	}
	runTmux("select-pane", "-t", h.PaneID)
}

func (p *painter) onClick(viewportRow int) {
	if p.frame == nil {
		return
	}
	logicalRow := p.scrollOff + viewportRow
	var found *hit
	for i := len(p.frame.Hits) - 1; i >= 0; i-- {
		if p.frame.Hits[i].Row == logicalRow {
			found = &p.frame.Hits[i]
			break
		}
	}
	if found == nil {
		return
	}
	if found.Kind == "toggle" {
		p.sendToggle(found.AgentID)
		return
	}
	p.jumpToHit(found)
}

func (p *painter) onScroll(dir int) {
	if p.frame == nil {
		return
	}
	next := p.scrollOff + dir*scrollStep
	if maxScroll := p.maxScrollOffset(); next > maxScroll {
		next = maxScroll
	}
	if next < 0 {
		next = 0
	}
	if next == p.scrollOff {
		return
	}
	p.scrollOff = next
	// Immediate repaint from the cached frame: no daemon roundtrip.
	p.repaint()
}

func (p *painter) setFrame(f *frameMessage) {
	p.frame = f
	p.stale = false
	p.clampScroll()
	p.repaint()
}

func main() {
	opts, err := parseArgs(os.Args[1:])
	if err != nil {
		if errors.Is(err, errHelp) {
			fmt.Fprint(os.Stderr, usage)
			os.Exit(0)
		}
		fmt.Fprintf(os.Stderr, "sidebar-painter: %v\n", err)
		os.Exit(2)
	}

	p := &painter{
		opts:     opts,
		paneID:   os.Getenv("TMUX_PANE"),
		serverID: tmuxServerID(os.Getenv("TMUX")),
	}

	// Viewport: explicit test overrides win, else TIOCGWINSZ on stdout/stdin.
	rows, cols, haveSize := getWinsize(os.Stdout.Fd())
	if !haveSize {
		rows, cols, _ = getWinsize(os.Stdin.Fd())
	}
	if opts.rows > 0 {
		p.viewRows = opts.rows
	} else if rows > 0 {
		p.viewRows = rows
	}
	if opts.cols > 0 {
		p.viewCols = opts.cols
	} else if cols > 0 {
		p.viewCols = cols
	} else {
		p.viewCols = defaultWidth
	}

	stdoutIsTTY := false
	if _, ok := getTermios(os.Stdout.Fd()); ok {
		stdoutIsTTY = true
	}

	// Terminal setup: hidden cursor, mouse reporting, raw stdin.
	writeAll(os.Stdout, hideCursorSeq)
	if opts.mouse {
		writeAll(os.Stdout, mouseEnableSeq)
	}
	savedTermios, rawEnabled := makeRaw(os.Stdin.Fd())

	defer func() {
		if rawEnabled {
			saved := savedTermios
			setTermios(os.Stdin.Fd(), &saved)
		}
		writeAll(os.Stdout, mouseDisableSeq+showCursorSeq)
	}()

	placeholderShown := false
	if stdoutIsTTY {
		writeAll(os.Stdout, "\x1b[1;1H"+connectingLine+rowTail)
		placeholderShown = true
	}

	daemonCh := make(chan daemonEvent, 256)
	inputCh := make(chan inputEvent, 256)
	sigCh := make(chan os.Signal, 8)
	winchCh := make(chan os.Signal, 8)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)
	signal.Notify(winchCh, syscall.SIGWINCH)
	defer signal.Stop(sigCh)
	defer signal.Stop(winchCh)
	go readInput(inputCh)

	var (
		conn           net.Conn
		connID         int
		reconnectTimer *time.Timer
		emptyTimer     *time.Timer
		emptySince     time.Time
		backoff        = reconnectBaseBackoff
		stop           bool
	)

	scheduleReconnect := func() {
		if reconnectTimer != nil {
			reconnectTimer.Stop()
		}
		reconnectTimer = time.NewTimer(backoff)
		if backoff < reconnectMaxBackoff {
			backoff *= 2
			if backoff > reconnectMaxBackoff {
				backoff = reconnectMaxBackoff
			}
		}
	}

	handleDisconnect := func() {
		if conn == nil {
			return
		}
		_ = conn.Close()
		conn = nil
		p.conn = nil
		if p.frame != nil {
			p.stale = true
			p.repaint()
		}
		scheduleReconnect()
	}

	dial := func() {
		c, err := net.DialTimeout("unix", opts.socket, dialTimeout)
		if err != nil {
			scheduleReconnect()
			return
		}
		if reconnectTimer != nil {
			reconnectTimer.Stop()
			reconnectTimer = nil
		}
		connID++
		conn = c
		p.conn = c
		// Full repaint after (re)connect: clear the painted-line cache so the first
		// frame is painted as a first paint (overwriting any stale marker/artifacts).
		p.lastPainted = nil
		p.sendHello()
		go readDaemon(c, connID, daemonCh)
	}

	dial()

	for !stop {
		var reconnectC <-chan time.Time
		if reconnectTimer != nil {
			reconnectC = reconnectTimer.C
		}
		var emptyC <-chan time.Time
		if emptyTimer != nil {
			emptyC = emptyTimer.C
		}
		select {
		case ev := <-daemonCh:
			if ev.connID != connID || conn == nil {
				continue
			}
			switch ev.kind {
			case eventHelloOK:
				backoff = reconnectBaseBackoff
			case eventFrame:
				backoff = reconnectBaseBackoff
				if placeholderShown {
					placeholderShown = false
					if len(ev.frame.Rows) == 0 {
						// Clear the startup placeholder when the first frame is empty.
						writeAll(os.Stdout, "\x1b[1;1H"+rowTail)
					}
				}
				p.setFrame(ev.frame)
				if opts.exitWhenEmptySeconds > 0 {
					if ev.frame.StoreRecordCount == 0 {
						if emptySince.IsZero() {
							emptySince = time.Now()
							emptyTimer = time.NewTimer(time.Duration(opts.exitWhenEmptySeconds) * time.Second)
						}
					} else {
						emptySince = time.Time{}
						if emptyTimer != nil {
							emptyTimer.Stop()
							emptyTimer = nil
						}
					}
				}
			case eventPong:
				// informational
			case eventBye, eventError, "read_error":
				handleDisconnect()
			}
		case ev := <-inputCh:
			switch ev.kind {
			case inputQuit:
				stop = true
			case inputClick:
				p.onClick(ev.row)
			case inputScroll:
				p.onScroll(ev.dir)
			}
		case <-winchCh:
			newRows, newCols, ok := getWinsize(os.Stdout.Fd())
			if !ok {
				newRows, newCols, ok = getWinsize(os.Stdin.Fd())
			}
			if !ok {
				continue
			}
			if opts.rows == 0 && newRows > 0 {
				p.viewRows = newRows
			}
			if opts.cols == 0 && newCols > 0 && newCols != p.viewCols {
				p.viewCols = newCols
				if conn != nil {
					p.sendResize()
				}
			}
			p.clampScroll()
			// Repaint immediately with the new viewport; the daemon answers a width
			// change with a fresh frame that paintDiff will overlay.
			p.repaint()
		case <-sigCh:
			stop = true
		case <-reconnectC:
			reconnectTimer = nil
			dial()
		case <-emptyC:
			emptyTimer = nil
			stop = true
		}
	}

	if conn != nil {
		_ = conn.Close()
		conn = nil
		p.conn = nil
	}
}
