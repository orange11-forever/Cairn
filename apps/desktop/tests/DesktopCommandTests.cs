using System;

internal static class DesktopCommandTests
{
    private static void Main()
    {
        string origin = "http://127.0.0.1:58888";
        foreach (string action in new [] { "models", "backup", "restore", "folder", "diagnostics" })
            Assert(CairnWindow.DesktopAction(origin, origin + "/login", "\"cairn:settings:" + action + "\"") == action);
        foreach (string theme in new [] { "dark", "light" })
            Assert(CairnWindow.DesktopAction(origin, origin, "\"cairn:theme:" + theme + "\"") == "theme-" + theme);
        Assert(CairnWindow.DesktopAction(origin, origin, "\"cairn:github:authorize\"") == "github-authorize");
        Assert(CairnWindow.DesktopAction(origin, origin, "\"cairn:repository:folder\"") == "repository-folder");
        foreach (string source in new [] { "https://evil.example", "http://127.0.0.1:58889", "http://localhost:58888", "file:///page.html", "invalid" })
            Assert(CairnWindow.DesktopAction(origin, source, "\"cairn:settings:backup\"") == null);
        foreach (string message in new [] { "{}", "null", "[]", "\"cairn:settings:delete\"", "\"cairn:settings:backup C:\\\\Users\"", "\"cairn:github:authorize https://evil.example\"" })
            Assert(CairnWindow.DesktopAction(origin, origin, message) == null);
        Assert(CairnWindow.NewWindowAction(origin, origin + "/api/v1/projects/11111111-2222-3333-4444-555555555555/knowledge/resources/66666666-7777-8888-9999-aaaaaaaaaaaa/download") == "download");
        Assert(CairnWindow.NewWindowAction(origin, origin + "/desktop/objects/org/project/item?downloadName=report.pdf&expires=12345&signature=deadbeef") == "download");
        Assert(CairnWindow.NewWindowAction(origin, "https://github.com/orange11-forever/Cairn/pull/42") == "external");
        Assert(CairnWindow.NewWindowAction(origin, "https://github.com/org-1/my.repo_2/pull/999") == "external");
        foreach (string blocked in new string[] {
            null,
            "",
            "not-a-uri",
            origin,
            origin + "/projects/123",
            origin + "/desktop/objects/",
            origin + "/desktop/objects/../settings.json",
            origin + "/api/v1/projects/p1/knowledge/resources/r1/download?extra=1",
            origin + "/api/v1/projects/p1/knowledge/resources/r1/download#frag",
            "http://127.0.0.1:58889/api/v1/projects/p1/knowledge/resources/r1/download",
            "http://localhost:58888/desktop/objects/org/item",
            "http://github.com/orange11-forever/Cairn/pull/42",
            "https://evil.github.com/orange11-forever/Cairn/pull/42",
            "https://github.com.evil.example/orange11-forever/Cairn/pull/42",
            "https://user:pass@github.com/orange11-forever/Cairn/pull/42",
            "https://github.com:443/orange11-forever/Cairn/pull/42",
            "https://github.com/orange11-forever/Cairn/pull/0",
            "https://github.com/orange11-forever/Cairn/pull/42?tab=files",
            "https://github.com/orange11-forever/Cairn/pull/42#discussion_r1",
            "https://github.com/orange11-forever/Cairn/pull/42\n",
            "https://github.com/orange11-forever/Cairn/issues/42",
            "https://github.com/orange11-forever/../pull/42",
            "https://github.com/orange11-forever/Cairn/pull/42&calc.exe",
            "javascript:alert(1)",
            "file:///C:/Windows/System32/cmd.exe",
            "https://example.com"
        })
            Assert(CairnWindow.NewWindowAction(origin, blocked) == null);
        Console.WriteLine("PASS: only fixed desktop commands and allowed new-window targets from the exact local origin are accepted");
    }
    private static void Assert(bool value) { if (!value) throw new Exception("Desktop command boundary failed"); }
}
