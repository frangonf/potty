{
  pkgs,
  inputs,
  ...
}:
let
  tools = import ./nix/toolchain.nix { inherit pkgs; };
in
{
  imports = [ ./nix/tasks.nix ];
  packages = [
    tools.node
    tools.pnpm
    pkgs.git
    pkgs.go_1_26
    # Verify official runtime archives during the manual packaging experiment.
    pkgs.gnupg
    pkgs.nixfmt
  ];

  cachix.enable = false;
  dotenv.disableHint = true;

  # The tagged 2.4.0 modules report stale latest-version metadata.
  # Read the version from the pinned devenv source's Cargo manifest.
  devenv.latestVersion =
    (builtins.fromTOML (builtins.readFile "${inputs.devenv.outPath}/../../Cargo.toml"))
    .workspace.package.version;

  enterTest = ''
    test "$(node --version)" = "v${tools.node.version}"
    test "$(pnpm --version)" = "${tools.pnpm.version}"
  '';
}
