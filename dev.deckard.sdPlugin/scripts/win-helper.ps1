# Deckard Windows helper. Long-running: reads one JSON request per line on stdin, writes one JSON response per line.
#   {"id":1,"op":"chain","pid":123}        -> ancestors of pid: [{pid,name,hwnd,title}]
#   {"id":2,"op":"focus","hwnd":456}       -> {ok}
#   {"id":7,"op":"focusTab","pid":123}     -> {ok,tab}  (window, and Windows Terminal tab, of pid's console)
#   {"id":8,"op":"consoleWindow","pid":1}  -> {hwnd,terminal}  (window owning pid's console; terminal: Windows Terminal)
#   {"id":9,"op":"endSession","pid":123}   -> {ok,closed}  (claude processes only: end it, close its tab or console window)
#   {"id":3,"op":"alive","pids":[1,2]}     -> [pids still running]
#   {"id":4,"op":"open","url":"claude://"} -> {ok}   (claude:// URLs only)
#   {"id":5,"op":"openFile","path":"..."} -> {ok}    (.html files in ~/.deckard/briefs or %TEMP%/deckard-diffs only)
$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

public static class DeckardWin {
    [StructLayout(LayoutKind.Sequential)]
    struct PBI { public IntPtr ExitStatus; public IntPtr Peb; public IntPtr Affinity; public IntPtr Priority; public IntPtr Pid; public IntPtr ParentPid; }

    [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr h, int cls, ref PBI pbi, int len, out int ret);
    [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
    [DllImport("kernel32.dll")] static extern bool GetProcessTimes(IntPtr h, out long created, out long exited, out long kernel, out long user);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();

    delegate bool EnumProc(IntPtr hwnd, IntPtr lParam);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr lParam);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr hwnd, uint cmd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hwnd, StringBuilder s, int n);
    [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hwnd, int cmd);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr hwnd);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool attach);
    [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);

    const uint QUERY_LIMITED = 0x1000;

    static long Created(int pid) {
        IntPtr h = OpenProcess(QUERY_LIMITED, false, pid);
        if (h == IntPtr.Zero) return 0;
        try { long c, e, k, u; return GetProcessTimes(h, out c, out e, out k, out u) ? c : 0; } finally { CloseHandle(h); }
    }

    public static int Parent(int pid) {
        IntPtr h = OpenProcess(QUERY_LIMITED, false, pid);
        if (h == IntPtr.Zero) return 0;
        try {
            PBI pbi = new PBI(); int ret;
            if (NtQueryInformationProcess(h, 0, ref pbi, Marshal.SizeOf(pbi), out ret) != 0) return 0;
            int parent = pbi.ParentPid.ToInt32();
            // A parent that started after the child is a reused pid, not the real parent.
            long pc = Created(parent), cc = Created(pid);
            if (pc == 0 || (cc != 0 && pc > cc)) return 0;
            return parent;
        } finally { CloseHandle(h); }
    }

    public static IntPtr WindowOf(int pid) {
        IntPtr found = IntPtr.Zero;
        EnumWindows((hwnd, l) => {
            uint wpid; GetWindowThreadProcessId(hwnd, out wpid);
            if (wpid == pid && IsWindowVisible(hwnd) && GetWindow(hwnd, 4) == IntPtr.Zero && GetWindowTextLength(hwnd) > 0) { found = hwnd; return false; }
            return true;
        }, IntPtr.Zero);
        return found;
    }

    public static string Title(IntPtr hwnd) {
        StringBuilder sb = new StringBuilder(512); GetWindowText(hwnd, sb, sb.Capacity); return sb.ToString();
    }

    public static string Name(int pid) {
        try { return Process.GetProcessById(pid).ProcessName; } catch { return null; }
    }

    public static bool Focus(IntPtr hwnd) {
        if (IsIconic(hwnd)) ShowWindow(hwnd, 9);
        IntPtr fg = GetForegroundWindow();
        uint dummy;
        uint fgThread = GetWindowThreadProcessId(fg, out dummy);
        uint me = GetCurrentThreadId();
        bool attached = fgThread != 0 && fgThread != me && AttachThreadInput(me, fgThread, true);
        BringWindowToTop(hwnd);
        SetForegroundWindow(hwnd);
        if (attached) AttachThreadInput(me, fgThread, false);
        if (GetForegroundWindow() != hwnd) {
            // Fallback: a synthetic Alt tap lets a background process take the foreground.
            keybd_event(0x12, 0, 1, UIntPtr.Zero); keybd_event(0x12, 0, 3, UIntPtr.Zero);
            SetForegroundWindow(hwnd);
        }
        return GetForegroundWindow() == hwnd;
    }

    // Console of another process (a session's Claude Code), to find its Windows Terminal tab by a marker title.
    [DllImport("kernel32.dll")] static extern bool FreeConsole();
    [DllImport("kernel32.dll")] static extern bool AttachConsole(int pid);
    [DllImport("kernel32.dll")] static extern IntPtr GetConsoleWindow();
    [DllImport("kernel32.dll")] static extern bool SetConsoleCtrlHandler(IntPtr handler, bool add);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern int GetConsoleTitle(StringBuilder s, int n);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool SetConsoleTitle(string s);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, StringBuilder s, int n);

    static string savedTitle;
    static string marker;

    public static string ClassOf(IntPtr hwnd) {
        StringBuilder sb = new StringBuilder(256); GetClassName(hwnd, sb, sb.Capacity); return sb.ToString();
    }

    // Attach to pid's console and put marker in its title. Returns the window that owns the console: for a
    // Windows Terminal tab (ConPTY) that is the terminal window; for a classic console it is zero.
    public static IntPtr BeginMark(int pid, string mark) {
        FreeConsole();
        if (!AttachConsole(pid)) return IntPtr.Zero;
        SetConsoleCtrlHandler(IntPtr.Zero, true); // Ctrl+C in that console must not reach this helper.
        IntPtr owner = GetWindow(GetConsoleWindow(), 4);
        if (owner == IntPtr.Zero) { FreeConsole(); return IntPtr.Zero; }
        StringBuilder sb = new StringBuilder(1024); GetConsoleTitle(sb, sb.Capacity);
        savedTitle = sb.ToString(); marker = mark;
        SetConsoleTitle(mark);
        return owner;
    }

    // Claude Code rewrites the title (spinner) while it works: keep putting the marker back.
    public static void Remark() { if (marker != null) SetConsoleTitle(marker); }

    public static void EndMark() {
        if (marker != null) SetConsoleTitle(savedTitle);
        marker = null; savedTitle = null;
        FreeConsole();
    }

    // The window that owns pid's console (see BeginMark), without touching its title.
    public static IntPtr ConsoleOwner(int pid) {
        FreeConsole();
        if (!AttachConsole(pid)) return IntPtr.Zero;
        SetConsoleCtrlHandler(IntPtr.Zero, true);
        IntPtr owner = GetWindow(GetConsoleWindow(), 4);
        FreeConsole();
        return owner;
    }

    // pid and every process below it, root first. Collected before anything is killed: once a parent is gone its
    // children can no longer be traced to it.
    public static List<int> Tree(int root) {
        Dictionary<int, List<int>> kids = new Dictionary<int, List<int>>();
        foreach (Process p in Process.GetProcesses()) {
            int parent = Parent(p.Id);
            if (parent == 0) continue;
            if (!kids.ContainsKey(parent)) kids[parent] = new List<int>();
            kids[parent].Add(p.Id);
        }
        List<int> all = new List<int> { root };
        for (int i = 0; i < all.Count; i++) if (kids.ContainsKey(all[i])) all.AddRange(kids[all[i]]);
        return all;
    }

    public static void KillTree(int root) {
        foreach (int pid in Tree(root)) {
            try { Process.GetProcessById(pid).Kill(); } catch { }
        }
    }

    [DllImport("kernel32.dll")] static extern uint GetConsoleProcessList(uint[] list, uint count);

    // Processes attached to pid's console, this helper left out. Empty when pid has no console.
    public static List<int> ConsoleProcesses(int pid) {
        List<int> found = new List<int>();
        FreeConsole();
        if (!AttachConsole(pid)) return found;
        SetConsoleCtrlHandler(IntPtr.Zero, true);
        uint[] list = new uint[256];
        uint n = GetConsoleProcessList(list, (uint)list.Length);
        int me = Process.GetCurrentProcess().Id;
        for (int i = 0; i < n && i < list.Length; i++) if ((int)list[i] != me) found.Add((int)list[i]);
        FreeConsole();
        return found;
    }

    public static bool WaitExit(int pid, int ms) {
        try { return Process.GetProcessById(pid).WaitForExit(ms); } catch { return true; }
    }
}
'@

$script:uiaLoaded = $false

# Bring the Windows Terminal tab of a console process to the front: mark its title, find the tab showing the
# marker, select it, focus its window. {ok, tab}: tab is false when only the window could be focused.
function Focus-Tab([int]$procId) {
    $mark = 'deckard-' + [Guid]::NewGuid().ToString('N').Substring(0, 12)
    $owner = [DeckardWin]::BeginMark($procId, $mark)
    if ($owner -eq [IntPtr]::Zero) { return @{ ok = $false; tab = $false } }
    $tab = $null
    try {
        if ([DeckardWin]::ClassOf($owner) -ne 'CASCADIA_HOSTING_WINDOW_CLASS') { return @{ ok = [DeckardWin]::Focus($owner); tab = $false } }
        if (-not $script:uiaLoaded) { Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes; $script:uiaLoaded = $true }
        $tab = Find-MarkedTab ([Windows.Automation.AutomationElement]::FromHandle($owner)) $mark
    } finally {
        [DeckardWin]::EndMark()
    }
    if ($tab) { $tab.GetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern).Select() }
    return @{ ok = [DeckardWin]::Focus($owner); tab = [bool]$tab }
}

function Find-MarkedTab($win, [string]$mark) {
    $A = [Windows.Automation.AutomationElement]
    $cond = New-Object Windows.Automation.AndCondition(
        (New-Object Windows.Automation.PropertyCondition($A::ControlTypeProperty, [Windows.Automation.ControlType]::TabItem)),
        (New-Object Windows.Automation.PropertyCondition($A::NameProperty, $mark)))
    $sw = [Diagnostics.Stopwatch]::StartNew()
    while ($sw.ElapsedMilliseconds -lt 1200) {
        $tab = $win.FindFirst([Windows.Automation.TreeScope]::Descendants, $cond)
        if ($tab) { return $tab }
        Start-Sleep -Milliseconds 40
        [DeckardWin]::Remark()
    }
    return $null
}

# End a Claude Code session: in Windows Terminal, close its tab when the session is the tab's only pane (as the
# tab's close button would: the processes in it get the close signal); in every case make sure the Claude Code
# process and everything below it are gone. Only ever ends a process named claude.
# {ok, closed: 'tab' | 'window' (a console window of its own) | $null}
function End-Session([int]$procId) {
    if ([DeckardWin]::Name($procId) -ne 'claude') { throw 'not a Claude Code process' }
    $mark = 'deckard-' + [Guid]::NewGuid().ToString('N').Substring(0, 12)
    $owner = [DeckardWin]::BeginMark($procId, $mark)
    $tab = $null; $panes = 0
    try {
        if ($owner -ne [IntPtr]::Zero -and [DeckardWin]::ClassOf($owner) -eq 'CASCADIA_HOSTING_WINDOW_CLASS') {
            if (-not $script:uiaLoaded) { Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes; $script:uiaLoaded = $true }
            $A = [Windows.Automation.AutomationElement]
            $win = $A::FromHandle($owner)
            $tab = Find-MarkedTab $win $mark
            if ($tab) {
                # Only the selected tab's panes (TermControl) are in the tree, and their names keep their first
                # title, so they cannot be matched to the marker. Select the tab and count once the panes shown are
                # not the ones shown before: other panes, or the same ones when it was already selected.
                # Unconfirmed: panes stays 0 and the tab is left open.
                $paneCond = New-Object Windows.Automation.PropertyCondition($A::ClassNameProperty, 'TermControl')
                $ids = { param($els) (@($els | ForEach-Object { $_.GetRuntimeId() -join '.' }) | Sort-Object) -join ',' }
                $sel = $tab.GetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern)
                if ($sel.Current.IsSelected) {
                    $panes = $win.FindAll([Windows.Automation.TreeScope]::Descendants, $paneCond).Count
                } else {
                    $before = & $ids $win.FindAll([Windows.Automation.TreeScope]::Descendants, $paneCond)
                    $sel.Select()
                    $sw = [Diagnostics.Stopwatch]::StartNew()
                    while ($sw.ElapsedMilliseconds -lt 1000) {
                        Start-Sleep -Milliseconds 40
                        $all = $win.FindAll([Windows.Automation.TreeScope]::Descendants, $paneCond)
                        if ($all.Count -gt 0 -and (& $ids $all) -ne $before) {
                            # Let the switch settle: the count must hold on a second look.
                            Start-Sleep -Milliseconds 80
                            $again = $win.FindAll([Windows.Automation.TreeScope]::Descendants, $paneCond)
                            if ((& $ids $again) -eq (& $ids $all)) { $panes = $all.Count; break }
                        }
                    }
                }
            }
        }
    } finally {
        # Detach before closing: a process still attached to the console would get its close signal too.
        [DeckardWin]::EndMark()
    }
    $closed = $null
    if ($tab -and $panes -eq 1) {
        $btn = $tab.FindFirst([Windows.Automation.TreeScope]::Children,
            (New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::AutomationIdProperty, 'CloseButton')))
        if ($btn) { $btn.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke(); $closed = 'tab' }
    }
    if ($closed -and [DeckardWin]::WaitExit($procId, 3000)) { return @{ ok = $true; closed = $closed } }
    # A console window of its own (no terminal or editor owns it): once Claude Code is gone, the shells that
    # started it are all that would keep the window open. Anything else in that console keeps it, and so does
    # being in a terminal or editor: those are never closed.
    $leftover = @()
    if ($owner -eq [IntPtr]::Zero) {
        $ancestors = @{}
        $p = [DeckardWin]::Parent($procId)
        for ($i = 0; $i -lt 8 -and $p -gt 4; $i++) { $ancestors[$p] = [DeckardWin]::Name($p); $p = [DeckardWin]::Parent($p) }
        $tree = [DeckardWin]::Tree($procId)
        $others = @([DeckardWin]::ConsoleProcesses($procId) | Where-Object { $tree -notcontains $_ })
        $shells = @('cmd', 'pwsh', 'powershell', 'bash', 'sh', 'zsh', 'wsl')
        if ($others.Count -gt 0 -and @($others | Where-Object { -not ($ancestors.ContainsKey($_) -and $shells -contains $ancestors[$_]) }).Count -eq 0) { $leftover = $others }
    }
    [DeckardWin]::KillTree($procId)
    # The shells alone, not their trees: a program started from one (start notepad) is not part of the session.
    foreach ($shell in $leftover) { Stop-Process -Id $shell -Force -ErrorAction SilentlyContinue }
    return @{ ok = $true; closed = $(if ($closed) { $closed } elseif ($leftover.Count) { 'window' } else { $null }) }
}

function Get-Chain([int]$procId) {
    $out = New-Object System.Collections.ArrayList
    $cur = $procId
    for ($i = 0; $i -lt 16 -and $cur -gt 4; $i++) {
        $name = [DeckardWin]::Name($cur)
        if (-not $name) { break }
        $hwnd = [DeckardWin]::WindowOf($cur)
        $title = if ($hwnd -ne [IntPtr]::Zero) { [DeckardWin]::Title($hwnd) } else { '' }
        [void]$out.Add([ordered]@{ pid = $cur; name = $name; hwnd = $hwnd.ToInt64(); title = $title })
        $cur = [DeckardWin]::Parent($cur)
    }
    return , $out.ToArray()
}

while ($null -ne ($line = [Console]::In.ReadLine())) {
    $req = $null
    try {
        $req = $line | ConvertFrom-Json
        $result = switch ($req.op) {
            'chain' { Get-Chain ([int]$req.pid) }
            'focus' { @{ ok = [DeckardWin]::Focus([IntPtr][long]$req.hwnd) } }
            'focusTab' { Focus-Tab ([int]$req.pid) }
            'consoleWindow' {
                $owner = [DeckardWin]::ConsoleOwner([int]$req.pid)
                @{ hwnd = $owner.ToInt64(); terminal = ($owner -ne [IntPtr]::Zero -and [DeckardWin]::ClassOf($owner) -eq 'CASCADIA_HOSTING_WINDOW_CLASS') }
            }
            'endSession' { End-Session ([int]$req.pid) }
            'alive' { , @($req.pids | Where-Object { [DeckardWin]::Name([int]$_) }) }
            'open' {
                if (-not ([string]$req.url).StartsWith('claude://')) { throw 'only claude:// URLs' }
                Start-Process ([string]$req.url); @{ ok = $true }
            }
            'openFile' {
                # Only pages written by the plugin: .html files directly inside ~/.deckard/briefs (briefs) or
                # %TEMP%/deckard-diffs (diff pages; the same folder as Node's os.tmpdir()).
                $tmp = if ($env:TEMP) { $env:TEMP } else { $env:TMP }
                $dirs = @([IO.Path]::GetFullPath((Join-Path $env:USERPROFILE '.deckard/briefs')), [IO.Path]::GetFullPath((Join-Path $tmp 'deckard-diffs')))
                $file = [IO.Path]::GetFullPath([string]$req.path)
                if ($dirs -notcontains [IO.Path]::GetDirectoryName($file) -or [IO.Path]::GetExtension($file) -ne '.html' -or -not (Test-Path -LiteralPath $file -PathType Leaf)) { throw 'only briefs can be opened' }
                Start-Process -FilePath $file; @{ ok = $true }
            }
            'ping' { @{ ok = $true } }
            default { throw "unknown op $($req.op)" }
        }
        $resp = @{ id = $req.id; result = $result }
    } catch {
        $resp = @{ id = $(if ($req) { $req.id } else { 0 }); error = "$_" }
    }
    [Console]::Out.WriteLine(($resp | ConvertTo-Json -Compress -Depth 6))
    [Console]::Out.Flush()
}
