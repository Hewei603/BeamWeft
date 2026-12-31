using System;
using System.Diagnostics;
using System.IO;
using System.Text.RegularExpressions;

// Stable stdio command across side-by-side application upgrades. Inherit the
// host's pipes directly. Only the MCP SDK writes to standard output.
internal static class BeamWeftMcp {
    // Encode one Windows argv entry, including paths ending in backslashes.
    static string Quote(string value) {
        return "\"" + Regex.Replace(value, @"(\\*)(""|$)", m =>
            m.Groups[1].Value + m.Groups[1].Value + (m.Groups[2].Length > 0 ? "\\\"" : "")) + "\"";
    }

    static int Main(string[] args) {
        bool batch = args.Length > 0 && args[0] == "--offline";
        bool configure = args.Length == 1 && args[0] == "--config";
        bool register = args.Length == 2 && args[0] == "--register" && (args[1] == "codex" || args[1] == "claude");
        if (args.Length != 0 && !configure && !register && !batch) {
            Console.Error.WriteLine("Usage: BeamWeft-MCP.exe [--config | --register codex | --register claude | --offline COMMAND ...]");
            return 2;
        }
        try {
            string root = AppDomain.CurrentDomain.BaseDirectory;
            string version = File.ReadAllText(Path.Combine(root, "mcp-version.txt")).Trim();
            if (!Regex.IsMatch(version, @"^[A-Za-z0-9][A-Za-z0-9.+_-]*$"))
                throw new InvalidDataException("Unknown BeamWeft installation.");
            string home = Path.Combine(root, "versions", version);
            string pythonArgs;
            if (batch) {
                string script = Path.Combine(home, "backend", "beamweft", "__main__.py");
                string rest = args.Length == 1
                    ? "mcp serve"
                    : String.Join(" ", Array.ConvertAll(args, Quote), 1, args.Length - 1);
                pythonArgs = "-I -X utf8 -u " + Quote(script) + " " + rest;
            } else {
                string script = Path.Combine(home, "backend", "scripts",
                    args.Length == 0 ? "beamweft_mcp.py" : "connect_mcp.py");
                pythonArgs = "-I -X utf8 -u " + Quote(script) + " " + String.Join(" ", args);
            }
            var start = new ProcessStartInfo(Path.Combine(home, "runtime", "python.exe"), pythonArgs);
            start.UseShellExecute = false;
            start.WorkingDirectory = batch ? Environment.CurrentDirectory : home;
            if (batch) {
                string backendPath = Path.Combine(home, "backend");
                start.EnvironmentVariables["PYTHONPATH"] = backendPath;
                start.EnvironmentVariables["BEAMWEFT_VIEWER_DIST"] = Path.Combine(home, "frontend", "dist");
            }
            start.EnvironmentVariables["BEAMWEFT_NO_DOTENV"] = "1";
            if (String.IsNullOrEmpty(start.EnvironmentVariables["BEAMWEFT_DATA_DIR"]))
                start.EnvironmentVariables["BEAMWEFT_DATA_DIR"] = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "BeamWeft", "Library");
            using (var child = Process.Start(start)) {
                child.WaitForExit();
                return child.ExitCode;
            }
        } catch (Exception ex) {
            Console.Error.WriteLine("BeamWeft MCP could not start. Repair the desktop installation. " + ex.Message);
            return 1;
        }
    }
}
