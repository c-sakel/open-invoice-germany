// Test-Kindprozess: schreibt mehr als die erlaubte Ergebnisgroesse auf stdout.
process.stdout.write("x".repeat(4 * 1024 * 1024), () => process.exit(0));
