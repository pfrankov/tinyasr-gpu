// Optional macOS benchmark helper. Sample only the isolated Chrome instance.
#include <inttypes.h>
#include <libproc.h>
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/resource.h>

int main(int argc, char **argv) {
    if (argc < 2 || argc > 128) return 1;
    uint64_t cycles = 0, instructions = 0, energy = 0;
    for (int i = 1; i < argc; ++i) {
        char *end;
        long pid = strtol(argv[i], &end, 10);
        if (*end || pid < 1 || pid > INT_MAX) return 1;
        struct rusage_info_v6 info;
        if (proc_pid_rusage((int)pid, RUSAGE_INFO_V6, (rusage_info_t *)&info) != 0) {
            perror("proc_pid_rusage");
            return 1;
        }
        cycles += info.ri_cycles;
        instructions += info.ri_instructions;
        energy += info.ri_energy_nj;
    }
    printf("{\"cycles\":%" PRIu64 ",\"instructions\":%" PRIu64 ",\"energyNJ\":%" PRIu64 "}\n",
           cycles, instructions, energy);
    return 0;
}
