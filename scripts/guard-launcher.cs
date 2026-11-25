using System;
using System.Diagnostics;
using System.IO;
using System.Text;

// Batch launchers reinterpret Git's regexes and PR text as shell operators.
class GuardLauncher
{
    static string Quote(string value)
    {
        var quoted = new StringBuilder("\"");
        int slashes = 0;
        foreach (char c in value)
        {
            if (c == '\\') { slashes++; continue; }
            quoted.Append('\\', c == '"' ? slashes * 2 + 1 : slashes);
            quoted.Append(c);
            slashes = 0;
        }
        quoted.Append('\\', slashes * 2);
        return quoted.Append('"').ToString();
    }

    static int Main(string[] args)
    {
        try
        {
            string executable = System.Reflection.Assembly.GetExecutingAssembly().Location;
            string script = Path.Combine(Path.GetDirectoryName(executable), "guard-" + Path.GetFileNameWithoutExtension(executable) + ".js");
            var command = new StringBuilder(Quote(script));
            foreach (string arg in args) command.Append(' ').Append(Quote(arg));
            var start = new ProcessStartInfo("node", command.ToString());
            start.UseShellExecute = false;
            using (var child = Process.Start(start))
            {
                child.WaitForExit();
                return child.ExitCode;
            }
        }
        catch (Exception error)
        {
            Console.Error.WriteLine("Task runner guard failed: " + error.Message);
            return 1;
        }
    }
}
