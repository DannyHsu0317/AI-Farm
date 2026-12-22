#!/usr/bin/env node
/**
 * AI Farm Monitor · Xcode 工程文件生成器
 * 扫描 ios/AIFarmMonitor/AIFarmMonitor 下的 Swift 源文件与资源，生成：
 *   - AIFarmMonitor.xcodeproj/project.pbxproj
 *   - AIFarmMonitor.xcodeproj/project.xcworkspace/contents.xcworkspacedata
 *   - AIFarmMonitor.xcodeproj/xcshareddata/xcschemes/AIFarmMonitor.xcscheme
 * 新增 / 删除源文件后重新运行本脚本即可同步工程（不需要手改 pbxproj）。
 * 用法：node ios/tools/gen-xcodeproj.js
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const IOS_DIR = path.dirname(path.dirname(path.resolve(__filename))); // ios/
const PROJ_DIR = path.join(IOS_DIR, 'AIFarmMonitor');
const SRC_DIR = path.join(PROJ_DIR, 'AIFarmMonitor');
const XCODEPROJ = path.join(PROJ_DIR, 'AIFarmMonitor.xcodeproj');

const SWIFT_GROUPS = ['App', 'Models', 'Services', 'Views'];
const RESOURCE_FILES = ['Resources/Assets.xcassets'];
const CONFIG_FILES = ['Config/Shared.xcconfig', 'Config/Debug.xcconfig', 'Config/Release.xcconfig'];

function id(key) {
  return crypto.createHash('sha1').update(String(key)).digest('hex').slice(0, 24).toUpperCase();
}

function listSwift() {
  const out = [];
  const rootFiles = fs.readdirSync(SRC_DIR).filter(f => f.endsWith('.swift')).sort();
  for (const f of rootFiles) out.push({ group: '', name: f, rel: f });
  for (const g of SWIFT_GROUPS) {
    const dir = path.join(SRC_DIR, g);
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir).filter(x => x.endsWith('.swift')).sort()) {
      out.push({ group: g, name: f, rel: g + '/' + f });
    }
  }
  return out;
}

function q(s) {
  // pbxproj 字符串：含特殊字符时加引号
  if (/^[A-Za-z0-9_./]+$/.test(s)) return s;
  return '"' + String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
}

function main() {
  const swift = listSwift();
  if (!swift.length) {
    console.error('未找到 Swift 源文件：' + SRC_DIR);
    process.exit(1);
  }
  for (const r of RESOURCE_FILES) {
    if (!fs.existsSync(path.join(SRC_DIR, r))) {
      console.error('缺少资源：' + r);
      process.exit(1);
    }
  }
  for (const c of CONFIG_FILES) {
    if (!fs.existsSync(path.join(PROJ_DIR, c))) {
      console.error('缺少配置文件：' + c);
      process.exit(1);
    }
  }

  const ID = {
    project: id('project'),
    mainGroup: id('group:main'),
    productsGroup: id('group:products'),
    srcGroup: id('group:AIFarmMonitor'),
    resourcesGroup: id('group:Resources'),
    configGroup: id('group:Config'),
    appRef: id('fileref:product:AIFarmMonitor.app'),
    target: id('target:AIFarmMonitor'),
    sourcesPhase: id('phase:sources'),
    frameworksPhase: id('phase:frameworks'),
    resourcesPhase: id('phase:resources'),
    projectConfigList: id('configlist:project'),
    targetConfigList: id('configlist:target'),
    projectDebug: id('config:project:Debug'),
    projectRelease: id('config:project:Release'),
    targetDebug: id('config:target:Debug'),
    targetRelease: id('config:target:Release'),
  };

  const swiftRef = {};
  const swiftBuild = {};
  for (const s of swift) {
    swiftRef[s.rel] = id('fileref:swift:' + s.rel);
    swiftBuild[s.rel] = id('buildfile:swift:' + s.rel);
  }
  const resRef = {};
  const resBuild = {};
  for (const r of RESOURCE_FILES) {
    resRef[r] = id('fileref:res:' + r);
    resBuild[r] = id('buildfile:res:' + r);
  }
  const cfgRef = {};
  for (const c of CONFIG_FILES) cfgRef[c] = id('fileref:cfg:' + c);

  // ---------- PBXBuildFile ----------
  let buildFiles = '';
  for (const s of swift) {
    buildFiles += `\t\t${swiftBuild[s.rel]} /* ${s.name} in Sources */ = {isa = PBXBuildFile; fileRef = ${swiftRef[s.rel]} /* ${s.name} */; };\n`;
  }
  for (const r of RESOURCE_FILES) {
    const n = path.basename(r);
    buildFiles += `\t\t${resBuild[r]} /* ${n} in Resources */ = {isa = PBXBuildFile; fileRef = ${resRef[r]} /* ${n} */; };\n`;
  }

  // ---------- PBXFileReference ----------
  let fileRefs = '';
  fileRefs += `\t\t${ID.appRef} /* AIFarmMonitor.app */ = {isa = PBXFileReference; explicitFileType = wrapper.application; includeInIndex = 0; path = AIFarmMonitor.app; sourceTree = BUILT_PRODUCTS_DIR; };\n`;
  for (const s of swift) {
    fileRefs += `\t\t${swiftRef[s.rel]} /* ${s.name} */ = {isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = ${q(s.name)}; sourceTree = "<group>"; };\n`;
  }
  for (const r of RESOURCE_FILES) {
    const n = path.basename(r);
    fileRefs += `\t\t${resRef[r]} /* ${n} */ = {isa = PBXFileReference; lastKnownFileType = folder.assetcatalog; path = ${q(n)}; sourceTree = "<group>"; };\n`;
  }
  fileRefs += `\t\t${id('fileref:info')} /* Info.plist */ = {isa = PBXFileReference; lastKnownFileType = text.plist.xml; path = Info.plist; sourceTree = "<group>"; };\n`;
  for (const c of CONFIG_FILES) {
    const n = path.basename(c);
    fileRefs += `\t\t${cfgRef[c]} /* ${n} */ = {isa = PBXFileReference; lastKnownFileType = text.xcconfig; path = ${q(n)}; sourceTree = "<group>"; };\n`;
  }

  // ---------- PBXGroup ----------
  const rootSwift = swift.filter(s => s.group === '');
  const srcChildren = [];
  for (const s of rootSwift) srcChildren.push(`${swiftRef[s.rel]} /* ${s.name} */`);
  for (const g of SWIFT_GROUPS) {
    if (swift.some(s => s.group === g)) srcChildren.push(`${id('group:swift:' + g)} /* ${g} */`);
  }
  srcChildren.push(`${ID.resourcesGroup} /* Resources */`);

  let groups = '';
  groups += `\t\t${ID.mainGroup} = {\n\t\t\tisa = PBXGroup;\n\t\t\tchildren = (\n`;
  groups += `\t\t\t\t${ID.srcGroup} /* AIFarmMonitor */,\n\t\t\t\t${ID.configGroup} /* Config */,\n\t\t\t\t${ID.productsGroup} /* Products */,\n`;
  groups += `\t\t\t);\n\t\t\tsourceTree = "<group>";\n\t\t};\n`;
  groups += `\t\t${ID.productsGroup} /* Products */ = {\n\t\t\tisa = PBXGroup;\n\t\t\tchildren = (\n\t\t\t\t${ID.appRef} /* AIFarmMonitor.app */,\n\t\t\t);\n\t\t\tname = Products;\n\t\t\tsourceTree = "<group>";\n\t\t};\n`;
  groups += `\t\t${ID.srcGroup} /* AIFarmMonitor */ = {\n\t\t\tisa = PBXGroup;\n\t\t\tchildren = (\n`;
  for (const c of srcChildren) groups += `\t\t\t\t${c},\n`;
  groups += `\t\t\t);\n\t\t\tpath = AIFarmMonitor;\n\t\t\tsourceTree = "<group>";\n\t\t};\n`;
  for (const g of SWIFT_GROUPS) {
    const list = swift.filter(s => s.group === g);
    if (!list.length) continue;
    groups += `\t\t${id('group:swift:' + g)} /* ${g} */ = {\n\t\t\tisa = PBXGroup;\n\t\t\tchildren = (\n`;
    for (const s of list) groups += `\t\t\t\t${swiftRef[s.rel]} /* ${s.name} */,\n`;
    groups += `\t\t\t);\n\t\t\tpath = ${g};\n\t\t\tsourceTree = "<group>";\n\t\t};\n`;
  }
  groups += `\t\t${ID.resourcesGroup} /* Resources */ = {\n\t\t\tisa = PBXGroup;\n\t\t\tchildren = (\n`;
  for (const r of RESOURCE_FILES) groups += `\t\t\t\t${resRef[r]} /* ${path.basename(r)} */,\n`;
  groups += `\t\t\t\t${id('fileref:info')} /* Info.plist */,\n`;
  groups += `\t\t\t);\n\t\t\tpath = Resources;\n\t\t\tsourceTree = "<group>";\n\t\t};\n`;
  groups += `\t\t${ID.configGroup} /* Config */ = {\n\t\t\tisa = PBXGroup;\n\t\t\tchildren = (\n`;
  for (const c of CONFIG_FILES) groups += `\t\t\t\t${cfgRef[c]} /* ${path.basename(c)} */,\n`;
  groups += `\t\t\t);\n\t\t\tpath = Config;\n\t\t\tsourceTree = "<group>";\n\t\t};\n`;

  // ---------- Build phases ----------
  let sourcesList = '';
  for (const s of swift) sourcesList += `\t\t\t\t${swiftBuild[s.rel]} /* ${s.name} in Sources */,\n`;
  let resourcesList = '';
  for (const r of RESOURCE_FILES) resourcesList += `\t\t\t\t${resBuild[r]} /* ${path.basename(r)} in Resources */,\n`;

  const projectSettings = `\t\t\t\tALWAYS_SEARCH_USER_PATHS = NO;
\t\t\t\tCLANG_ANALYZER_NONNULL = YES;
\t\t\t\tCLANG_CXX_LANGUAGE_STANDARD = "gnu++20";
\t\t\t\tCLANG_ENABLE_MODULES = YES;
\t\t\t\tCLANG_ENABLE_OBJC_ARC = YES;
\t\t\t\tCLANG_ENABLE_OBJC_WEAK = YES;
\t\t\t\tCLANG_WARN_BOOL_CONVERSION = YES;
\t\t\t\tCLANG_WARN_EMPTY_BODY = YES;
\t\t\t\tCLANG_WARN_UNREACHABLE_CODE = YES;
\t\t\t\tCOPY_PHASE_STRIP = NO;
\t\t\t\tENABLE_STRICT_OBJC_MSGSEND = YES;
\t\t\t\tGCC_C_LANGUAGE_STANDARD = gnu11;
\t\t\t\tGCC_NO_COMMON_BLOCKS = YES;
\t\t\t\tGCC_WARN_UNUSED_VARIABLE = YES;
\t\t\t\tIPHONEOS_DEPLOYMENT_TARGET = 16.0;
\t\t\t\tLOCALIZATION_PREFERS_STRING_CATALOGS = YES;
\t\t\t\tMTL_FAST_MATH = YES;
\t\t\t\tSDKROOT = iphoneos;`;

  const targetSettings = `\t\t\t\tCODE_SIGN_STYLE = Automatic;
\t\t\t\tCURRENT_PROJECT_VERSION = 1;
\t\t\t\tDEVELOPMENT_TEAM = "";
\t\t\t\tGENERATE_INFOPLIST_FILE = NO;
\t\t\t\tIPHONEOS_DEPLOYMENT_TARGET = 16.0;
\t\t\t\tLD_RUNPATH_SEARCH_PATHS = (
\t\t\t\t\t"$(inherited)",
\t\t\t\t\t"@executable_path/Frameworks",
\t\t\t\t);
\t\t\t\tMARKETING_VERSION = 1.0.0;
\t\t\t\tPRODUCT_BUNDLE_IDENTIFIER = com.aifarm.monitor;
\t\t\t\tPRODUCT_NAME = "$(TARGET_NAME)";
\t\t\t\tSWIFT_EMIT_LOC_STRINGS = NO;
\t\t\t\tSWIFT_VERSION = 5.0;
\t\t\t\tTARGETED_DEVICE_FAMILY = "1,2";`;

  const pbx = `// !$*UTF8*$!
{
	archiveVersion = 1;
	classes = {
	};
	objectVersion = 56;
	objects = {

/* Begin PBXBuildFile section */
${buildFiles}/* End PBXBuildFile section */

/* Begin PBXFileReference section */
${fileRefs}/* End PBXFileReference section */

/* Begin PBXFrameworksBuildPhase section */
		${ID.frameworksPhase} /* Frameworks */ = {
			isa = PBXFrameworksBuildPhase;
			buildActionMask = 2147483647;
			files = (
			);
			runOnlyForDeploymentPostprocessing = 0;
		};
/* End PBXFrameworksBuildPhase section */

/* Begin PBXGroup section */
${groups}/* End PBXGroup section */

/* Begin PBXNativeTarget section */
		${ID.target} /* AIFarmMonitor */ = {
			isa = PBXNativeTarget;
			buildConfigurationList = ${ID.targetConfigList} /* Build configuration list for PBXNativeTarget "AIFarmMonitor" */;
			buildPhases = (
				${ID.sourcesPhase} /* Sources */,
				${ID.frameworksPhase} /* Frameworks */,
				${ID.resourcesPhase} /* Resources */,
			);
			buildRules = (
			);
			dependencies = (
			);
			name = AIFarmMonitor;
			productName = AIFarmMonitor;
			productReference = ${ID.appRef} /* AIFarmMonitor.app */;
			productType = "com.apple.product-type.application";
		};
/* End PBXNativeTarget section */

/* Begin PBXProject section */
		${ID.project} /* Project object */ = {
			isa = PBXProject;
			attributes = {
				BuildIndependentTargetsInParallel = 1;
				LastSwiftUpdateCheck = 1500;
				LastUpgradeCheck = 1500;
				TargetAttributes = {
					${ID.target} = {
						CreatedOnToolsVersion = 15.0;
					};
				};
			};
			buildConfigurationList = ${ID.projectConfigList} /* Build configuration list for PBXProject "AIFarmMonitor" */;
			compatibilityVersion = "Xcode 14.0";
			developmentRegion = "zh-Hans";
			hasScannedForEncodings = 0;
			knownRegions = (
				en,
				Base,
				"zh-Hans",
			);
			mainGroup = ${ID.mainGroup};
			productRefGroup = ${ID.productsGroup} /* Products */;
			projectDirPath = "";
			projectRoot = "";
			targets = (
				${ID.target} /* AIFarmMonitor */,
			);
		};
/* End PBXProject section */

/* Begin PBXResourcesBuildPhase section */
		${ID.resourcesPhase} /* Resources */ = {
			isa = PBXResourcesBuildPhase;
			buildActionMask = 2147483647;
			files = (
${resourcesList}\t\t\t);
			runOnlyForDeploymentPostprocessing = 0;
		};
/* End PBXResourcesBuildPhase section */

/* Begin PBXSourcesBuildPhase section */
		${ID.sourcesPhase} /* Sources */ = {
			isa = PBXSourcesBuildPhase;
			buildActionMask = 2147483647;
			files = (
${sourcesList}\t\t\t);
			runOnlyForDeploymentPostprocessing = 0;
		};
/* End PBXSourcesBuildPhase section */

/* Begin XCBuildConfiguration section */
		${ID.projectDebug} /* Debug */ = {
			isa = XCBuildConfiguration;
			buildSettings = {
${projectSettings}
				DEBUG_INFORMATION_FORMAT = dwarf;
				ENABLE_TESTABILITY = YES;
				GCC_DYNAMIC_NO_PIC = NO;
				GCC_OPTIMIZATION_LEVEL = 0;
				GCC_PREPROCESSOR_DEFINITIONS = (
					"DEBUG=1",
					"$(inherited)",
				);
				ONLY_ACTIVE_ARCH = YES;
				SWIFT_ACTIVE_COMPILATION_CONDITIONS = "DEBUG $(inherited)";
				SWIFT_OPTIMIZATION_LEVEL = "-Onone";
			};
			name = Debug;
		};
		${ID.projectRelease} /* Release */ = {
			isa = XCBuildConfiguration;
			buildSettings = {
${projectSettings}
				DEBUG_INFORMATION_FORMAT = "dwarf-with-dsym";
				ENABLE_NS_ASSERTIONS = NO;
				SWIFT_COMPILATION_MODE = wholemodule;
				SWIFT_OPTIMIZATION_LEVEL = "-O";
				VALIDATE_PRODUCT = YES;
			};
			name = Release;
		};
		${ID.targetDebug} /* Debug */ = {
			isa = XCBuildConfiguration;
			baseConfigurationReference = ${cfgRef['Config/Debug.xcconfig']} /* Debug.xcconfig */;
			buildSettings = {
${targetSettings}
			};
			name = Debug;
		};
		${ID.targetRelease} /* Release */ = {
			isa = XCBuildConfiguration;
			baseConfigurationReference = ${cfgRef['Config/Release.xcconfig']} /* Release.xcconfig */;
			buildSettings = {
${targetSettings}
			};
			name = Release;
		};
/* End XCBuildConfiguration section */

/* Begin XCConfigurationList section */
		${ID.projectConfigList} /* Build configuration list for PBXProject "AIFarmMonitor" */ = {
			isa = XCConfigurationList;
			buildConfigurations = (
				${ID.projectDebug} /* Debug */,
				${ID.projectRelease} /* Release */,
			);
			defaultConfigurationIsVisible = 0;
			defaultConfigurationName = Release;
		};
		${ID.targetConfigList} /* Build configuration list for PBXNativeTarget "AIFarmMonitor" */ = {
			isa = XCConfigurationList;
			buildConfigurations = (
				${ID.targetDebug} /* Debug */,
				${ID.targetRelease} /* Release */,
			);
			defaultConfigurationIsVisible = 0;
			defaultConfigurationName = Release;
		};
/* End XCConfigurationList section */
	};
	rootObject = ${ID.project} /* Project object */;
}
`;

  const scheme = `<?xml version="1.0" encoding="UTF-8"?>
<Scheme
   LastUpgradeVersion = "1500"
   version = "1.7">
   <BuildAction
      parallelizeBuildables = "YES"
      buildImplicitDependencies = "YES">
      <BuildActionEntries>
         <BuildActionEntry
            buildForTesting = "YES"
            buildForRunning = "YES"
            buildForProfiling = "YES"
            buildForArchiving = "YES"
            buildForAnalyzing = "YES">
            <BuildableReference
               BuildableIdentifier = "primary"
               BlueprintIdentifier = "${ID.target}"
               BuildableName = "AIFarmMonitor.app"
               BlueprintName = "AIFarmMonitor"
               ReferencedContainer = "container:AIFarmMonitor.xcodeproj">
            </BuildableReference>
         </BuildActionEntry>
      </BuildActionEntries>
   </BuildAction>
   <TestAction
      buildConfiguration = "Debug"
      selectedDebuggerIdentifier = "Xcode.DebuggerFoundation.Debugger.LLDB"
      selectedLauncherIdentifier = "Xcode.DebuggerFoundation.Launcher.LLDB"
      shouldUseLaunchSchemeArgsEnv = "YES">
      <Testables>
      </Testables>
   </TestAction>
   <LaunchAction
      buildConfiguration = "Debug"
      selectedDebuggerIdentifier = "Xcode.DebuggerFoundation.Debugger.LLDB"
      selectedLauncherIdentifier = "Xcode.DebuggerFoundation.Launcher.LLDB"
      launchStyle = "0"
      useCustomWorkingDirectory = "NO"
      ignoresPersistentStateOnLaunch = "NO"
      debugDocumentVersioning = "YES"
      debugServiceExtension = "internal"
      allowLocationSimulation = "YES">
      <BuildableProductRunnable
         runnableDebuggingMode = "0">
         <BuildableReference
            BuildableIdentifier = "primary"
            BlueprintIdentifier = "${ID.target}"
            BuildableName = "AIFarmMonitor.app"
            BlueprintName = "AIFarmMonitor"
            ReferencedContainer = "container:AIFarmMonitor.xcodeproj">
         </BuildableReference>
      </BuildableProductRunnable>
   </LaunchAction>
   <ProfileAction
      buildConfiguration = "Release"
      shouldUseLaunchSchemeArgsEnv = "YES"
      savedToolIdentifier = ""
      useCustomWorkingDirectory = "NO"
      debugDocumentVersioning = "YES">
      <BuildableProductRunnable
         runnableDebuggingMode = "0">
         <BuildableReference
            BuildableIdentifier = "primary"
            BlueprintIdentifier = "${ID.target}"
            BuildableName = "AIFarmMonitor.app"
            BlueprintName = "AIFarmMonitor"
            ReferencedContainer = "container:AIFarmMonitor.xcodeproj">
         </BuildableReference>
      </BuildableProductRunnable>
   </ProfileAction>
   <AnalyzeAction
      buildConfiguration = "Debug">
   </AnalyzeAction>
   <ArchiveAction
      buildConfiguration = "Release"
      revealArchiveInOrganizer = "YES">
   </ArchiveAction>
</Scheme>
`;

  const workspace = `<?xml version="1.0" encoding="UTF-8"?>
<Workspace
   version = "1.0">
   <FileRef
      location = "self:">
   </FileRef>
</Workspace>
`;

  fs.mkdirSync(path.join(XCODEPROJ, 'project.xcworkspace'), { recursive: true });
  fs.mkdirSync(path.join(XCODEPROJ, 'xcshareddata', 'xcschemes'), { recursive: true });
  fs.writeFileSync(path.join(XCODEPROJ, 'project.pbxproj'), pbx, 'utf8');
  fs.writeFileSync(path.join(XCODEPROJ, 'project.xcworkspace', 'contents.xcworkspacedata'), workspace, 'utf8');
  fs.writeFileSync(path.join(XCODEPROJ, 'xcshareddata', 'xcschemes', 'AIFarmMonitor.xcscheme'), scheme, 'utf8');

  console.log('已生成 Xcode 工程：' + XCODEPROJ);
  console.log('  Swift 源文件：' + swift.length + ' 个');
  for (const s of swift) console.log('    - ' + s.rel);
  console.log('  资源：' + RESOURCE_FILES.join(', '));
  console.log('  目标 ID：' + ID.target + '  工程 ID：' + ID.project);
}

main();
