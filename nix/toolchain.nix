{ pkgs }:
{
  # devenv.lock fixes the nixpkgs revision and therefore these versions.
  node = pkgs.nodejs_26;
  pnpm = pkgs.pnpm;
}
