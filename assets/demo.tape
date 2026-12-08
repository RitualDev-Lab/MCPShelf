# Charm VHS script — mcpshelf - Audited MCP Registry & 1-Click Installer
Output assets/demo.gif
Set Shell "bash"
Set FontSize 16
Set Width 920
Set Height 480
Set Theme "TokyoNight"
Set TypingSpeed 28ms

Type "# Problem: Guessing unverified MCP servers & hand-editing JSON across 6 IDEs"
Enter
Sleep 300ms
Type "npx -y @ritualdev-lab/mcpshelf search postgres"
Enter
Sleep 2s
Type "npx -y @ritualdev-lab/mcpshelf install server-postgres"
Enter
Sleep 2s
Sleep 3.5s
