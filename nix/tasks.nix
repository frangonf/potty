{ config, ... }:
let
  workspace = command: {
    exec = command;
    after = [ "workspace:install" ];
    cwd = config.devenv.root;
  };
in
{
  tasks = {
    "workspace:install" = {
      exec = "pnpm install --frozen-lockfile";
      cwd = config.devenv.root;
    };
    "potty:format" = workspace ''
      pnpm run format
      nixfmt devenv.nix nix/*.nix
    '';
    "potty:format-check" = workspace ''
      pnpm run format:check
      nixfmt --check devenv.nix nix/*.nix
    '';
    "potty:typecheck" = workspace "pnpm run typecheck";
    "potty:test" = workspace "pnpm test";
    "potty:bench" = workspace "pnpm bench";
    "potty:policy" = {
      exec = ''
        tools="$(nix-build --no-out-link nix/policy.nix)"
        PATH="$tools/bin:$PATH" sh testbench/policy.sh
      '';
      cwd = config.devenv.root;
    };
    "potty:check".after = [
      "potty:format-check"
      "potty:typecheck"
      "potty:test"
    ];
  };
}
