{
	description = "pstack-pi: Pi-native port of pstack, with the statechart toolchains";

	inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";

	outputs = { self, nixpkgs }:
		let
			# Upstream `skills/statechart/scripts/run.ts` pins TLC 1.7.4 and temurin-25, and
			# `scripts/lean/toolchain.ts` accepts only Lean v4.34.1. nixpkgs carries the first two;
			# Lean is fetched from its release zip with the checksums upstream records.
			leanVersion = "4.34.1";
			leanAssets = {
				aarch64-darwin = {
					file = "lean-4.34.1-darwin_aarch64.zip";
					sha256 = "9019fcd34e93fddf0ecf9d40d28f05a86ba563ac3b701a9c5116ce1c96379360";
				};
				x86_64-darwin = {
					file = "lean-4.34.1-darwin.zip";
					sha256 = "60b45c76003a4561fb66d7ec2003569006d255d2860179445e56d3e2a029090e";
				};
				x86_64-linux = {
					file = "lean-4.34.1-linux.zip";
					sha256 = "3013aba02bb8bf31b1cf8c9d956d60fb95bb1c10920dfe91abcaa59cb461ddac";
				};
				aarch64-linux = {
					file = "lean-4.34.1-linux_aarch64.zip";
					sha256 = "b4bcf1d79f1b5859c04625058d3707701d87a65815f7f0686a1f14df821954c5";
				};
			};
			systems = builtins.attrNames leanAssets;
			forEachSystem = f: nixpkgs.lib.genAttrs systems (system: f system nixpkgs.legacyPackages.${system});
			leanFor = pkgs: system:
				pkgs.stdenvNoCC.mkDerivation {
					pname = "lean";
					version = leanVersion;
					src = pkgs.fetchurl {
						url = "https://github.com/leanprover/lean4/releases/download/v${leanVersion}/${leanAssets.${system}.file}";
						sha256 = leanAssets.${system}.sha256;
					};
					nativeBuildInputs = [ pkgs.unzip ];
					# The release binaries carry their own rpath into ../lib, so leave them alone.
					dontFixup = true;
					dontStrip = true;
					dontPatchELF = true;
					installPhase = ''
						runHook preInstall
						mkdir -p $out
						unzip -q $src -d $out
						shopt -s dotglob
						mv $out/lean-${leanVersion}-*/* $out/
						rm -rf $out/lean-${leanVersion}-*
						runHook postInstall
					'';
				};
		in
		{
			packages = forEachSystem (system: pkgs:
				let lean = leanFor pkgs system;
				in {
					default = self.packages.${system}.statechart-toolchain;
					inherit lean;
					lean4341 = lean;
					statechart-toolchain = pkgs.symlinkJoin {
						name = "statechart-toolchain-${leanVersion}";
						paths = [ pkgs.nodejs_22 pkgs.temurin-bin-25 pkgs.tlaplus lean ];
					};
				});

			apps = forEachSystem (system: pkgs:
				let lean = leanFor pkgs system;
				in {
					default = self.apps.${system}.statechart;
					statechart = {
						type = "app";
						program = "${pkgs.writeShellApplication {
							name = "statechart";
							runtimeInputs = [ pkgs.nodejs_22 ];
							text = ''
								export TLA2TOOLS="${pkgs.tlaplus}/share/java/tla2tools.jar"
								export JAVA="${pkgs.temurin-bin-25}/bin/java"
								export LEAN_SYSROOT="${lean}"
								exec node --disable-warning=ExperimentalWarning \
									"${self}/skills/statechart/scripts/statechart.ts" "$@"
							'';
						}}/bin/statechart";
					};
				});

			devShells = forEachSystem (system: pkgs:
				let lean = leanFor pkgs system;
				in {
					# TLA+ only: the Lean release is a 300 MB download, and the Lean live
					# tests skip when LEAN_SYSROOT is unset.
					statechart = pkgs.mkShell {
						packages = [ pkgs.nodejs_22 pkgs.temurin-bin-25 pkgs.tlaplus ];
						shellHook = ''
							export TLA2TOOLS="${pkgs.tlaplus}/share/java/tla2tools.jar"
							export JAVA="${pkgs.temurin-bin-25}/bin/java"
						'';
					};
					default = pkgs.mkShell {
						packages = [
							pkgs.nodejs_22
							pkgs.temurin-bin-25
							pkgs.tlaplus
							lean
							pkgs.actionlint
						];
						shellHook = ''
							export TLA2TOOLS="${pkgs.tlaplus}/share/java/tla2tools.jar"
							export JAVA="${pkgs.temurin-bin-25}/bin/java"
							export LEAN_SYSROOT="${lean}"
						'';
					};
				});

			formatter = forEachSystem (_: pkgs: pkgs.nixpkgs-fmt);
		};
}
