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
    "potty:check".after = [
      "potty:format-check"
      "potty:typecheck"
      "potty:test"
    ];
  };
}
