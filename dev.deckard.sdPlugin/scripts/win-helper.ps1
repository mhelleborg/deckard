# Deckard Windows helper. Long-running: reads one JSON request per line on stdin, writes one JSON response per line.
#   {"id":1,"op":"chain","pid":123}        -> ancestors of pid: [{pid,name,hwnd,title}]
#   {"id":2,"op":"focus","hwnd":456}       -> {ok}
#   {"id":7,"op":"focusTab","pid":123}     -> {ok,tab}  (window, and Windows Terminal tab, of pid's console)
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
        $A = [Windows.Automation.AutomationElement]
        $cond = New-Object Windows.Automation.AndCondition(
            (New-Object Windows.Automation.PropertyCondition($A::ControlTypeProperty, [Windows.Automation.ControlType]::TabItem)),
            (New-Object Windows.Automation.PropertyCondition($A::NameProperty, $mark)))
        $win = $A::FromHandle($owner)
        $sw = [Diagnostics.Stopwatch]::StartNew()
        while ($sw.ElapsedMilliseconds -lt 1200) {
            $tab = $win.FindFirst([Windows.Automation.TreeScope]::Descendants, $cond)
            if ($tab) { break }
            Start-Sleep -Milliseconds 40
            [DeckardWin]::Remark()
        }
    } finally {
        [DeckardWin]::EndMark()
    }
    if ($tab) { $tab.GetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern).Select() }
    return @{ ok = [DeckardWin]::Focus($owner); tab = [bool]$tab }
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
