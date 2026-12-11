/**
 * Linework Automated Self-Test Suite (Modular Entrypoint)
 *
 * Usage:
 *   npm test                         Run all 8 domain suites (51 tests)
 *   npm test -- --list               List available suite IDs and test counts
 *   npm test -- economy              Run a single suite by ID
 *   npm test -- --suite map,routing  Run specific suites
 *   npm test -- --grep transfer      Filter tests by title substring
 */

import { TestRunner } from './tests/runner';
import { mapSuite } from './tests/suites/map.test';
import { geometrySuite } from './tests/suites/geometry.test';
import { routingSuite } from './tests/suites/routing.test';
import { linesCommandsSuite } from './tests/suites/linesCommands.test';
import { simulationSuite } from './tests/suites/simulation.test';
import { trafficPhysicsSuite } from './tests/suites/trafficPhysics.test';
import { economySuite } from './tests/suites/economy.test';
import { multiplayerSuite } from './tests/suites/multiplayer.test';
import { vehiclesSuite } from './tests/suites/vehicles.test';

const runner = new TestRunner();

runner.registerSuite(mapSuite);
runner.registerSuite(geometrySuite);
runner.registerSuite(routingSuite);
runner.registerSuite(linesCommandsSuite);
runner.registerSuite(simulationSuite);
runner.registerSuite(trafficPhysicsSuite);
runner.registerSuite(economySuite);
runner.registerSuite(multiplayerSuite);
runner.registerSuite(vehiclesSuite);

runner.run(process.argv.slice(2)).then((exitCode) => {
  if (exitCode !== 0) {
    process.exitCode = exitCode;
  }
});
