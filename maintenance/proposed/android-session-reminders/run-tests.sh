#!/usr/bin/env bash
# Compiles and runs the pure JVM tests of the proposed Android fixes without Gradle/Android SDK.
# Uses the Kotlin 2.0.21 compiler and JUnit bundled with Gradle 8.14.3 (override with GRADLE_LIB).
set -euo pipefail
cd "$(dirname "$0")"
L=${GRADLE_LIB:-/opt/gradle-8.14.3/lib}
j() { ls "$L"/$1*.jar | head -1; }
CP=$(j kotlin-stdlib-2):$(j kotlinx-coroutines-core-jvm):$(j junit-4):$(j hamcrest-core)
COMP=$(j kotlin-compiler-embeddable-2.0.21):$(j kotlin-stdlib-2):$(j kotlin-script-runtime):$(j kotlin-reflect):$(j trove4j):$(j annotations-24):$(j kotlinx-coroutines-core-jvm)
OUT=$(mktemp -d)
java -cp "$COMP" org.jetbrains.kotlin.cli.jvm.K2JVMCompiler -no-stdlib -no-reflect -jvm-target 17 -cp "$CP" -d "$OUT" $(find . -name '*.kt')
java -cp "$OUT:$CP" org.junit.runner.JUnitCore \
  pl.ride24.partner.push.BookingReminderPolicyTest \
  pl.ride24.partner.auth.SessionRefreshPolicyTest \
  pl.ride24.client.auth.SessionRefreshPolicyTest \
  pl.ride24.client.work.ClientReminderPolicyTest
